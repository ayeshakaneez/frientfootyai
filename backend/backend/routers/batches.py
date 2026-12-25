"""Several videos (chunks) from one match make one batch.

submit_batch saves the files. _advance starts one chunk at a time.
update_from_job records progress and _assemble joins the finished highlights.
combined_match reads the saved results for the match summary screen.
"""
import json
import logging
import os
import re
import subprocess
import threading
from datetime import datetime, timezone
from pathlib import Path
from uuid import uuid4

from fastapi import APIRouter, Depends, File, Form, HTTPException, UploadFile
from fastapi.responses import FileResponse
from sqlalchemy import text

from . import processing
from .. import match_lineups, written_summary
from ..schemas import TeamConfirmationRequest
from batch_video import batch_ready, ordered_chunks, read_match_clock, combine_reels
from feature_flags import load_features, separate_reels_enabled
from highlights.export import EVENT_REEL_FILES

router = APIRouter(prefix='/api/batches', tags=['batches'])
ROOT = processing.PROJECT_ROOT / 'backend' / 'batches'
ROOT.mkdir(parents=True, exist_ok=True)
LOCK = threading.RLock()
STATES = {}
MAX_CHUNKS = 20
KIT_FIELDS = ('team_a_name', 'team_a_color', 'team_b_name', 'team_b_color')


# Each batch has one folder. state.json lets us resume after a restart.
def _folder(batch_id):
    if not re.fullmatch(r'[a-f0-9-]{36}', batch_id):
        raise HTTPException(404, 'Batch not found.')
    return ROOT / batch_id


def _save(state):
    folder = _folder(state['batch_id'])
    folder.mkdir(parents=True, exist_ok=True)
    # Finish writing before replacing the previous copy.
    temporary = folder / 'state.tmp'
    temporary.write_text(json.dumps(state, ensure_ascii=False), encoding='utf-8')
    os.replace(temporary, folder / 'state.json')
    STATES[state['batch_id']] = state


def _load(batch_id):
    if batch_id in STATES:
        return STATES[batch_id]
    path = _folder(batch_id) / 'state.json'
    if not path.is_file():
        raise HTTPException(404, 'Batch not found.')
    STATES[batch_id] = json.loads(path.read_text(encoding='utf-8'))
    return STATES[batch_id]


def _chunk(state, chunk_id):
    for chunk in state['chunks']:
        if chunk['chunk_id'] == chunk_id:
            return chunk
    raise HTTPException(404, 'Chunk not found.')


def _recover_saved_match(row):
    """Reuse a match if SQL saved it before we could update state.json."""
    if not hasattr(processing, 'SessionLocal'):
        return False
    with processing.SessionLocal() as db:
        query = text("SELECT match_id FROM matches WHERE job_id = :job_id")
        match_id = db.execute(query, {"job_id": row["job_id"]}).scalar()
        if match_id is None:
            return False
        summary = processing.get_match_summary(match_id, db)

    scores = {}
    for play in summary['play']:
        scores[play['teamId']] = play['score']
    score_sheet = []
    for team in summary['teams']:
        score = scores.get(team['teamId'], 0)
        score_sheet.append({'team_name': team['teamName'], 'score': score})

    clips = []
    for event in summary['events']:
        if event.get('clipFileLocation'):
            clips.append({'url': event['clipFileLocation']})

    result = {
        'match_id': match_id,
        'events': summary['events'],
        'score_sheet': score_sheet,
        'reel': processing._reel(row['job_id']),
        'clips': clips,
    }
    row.update(status='completed', stage='Analysis complete', progress_percent=100, error=None, result=result)
    return True


# Start the next chunk or build the final reel.
def _schedule_if_ready(state):
    if state['status'] == 'processing' and batch_ready(state['chunks']):
        state['status'] = 'assembling'
        state['error'] = None
        _save(state)
        processing.job_queue.submit(_assemble, state['batch_id'])


def _advance(state):
    """Start the next included video only after the previous one finishes."""
    _schedule_if_ready(state)
    if state['status'] != 'processing' or not state.get('shared_team_reference'):
        return
    if state.get('active_chunk_id'):
        return

    kits_known = bool(state.get('team_reference'))
    for chunk in state['chunks']:
        if chunk.get('excluded') or chunk['status'] == 'completed':
            continue
        # If the first clip failed before kit confirmation, wait for retry or exclusion.
        if chunk['status'] == 'failed' and kits_known:
            continue
        if chunk['status'] != 'queued':
            return

        state['active_chunk_id'] = chunk['chunk_id']
        if kits_known:
            chunk['stage'] = 'Waiting for the analysis worker'
        else:
            chunk['stage'] = 'Starting team detection'
        _save(state)
        processing.job_queue.submit(_detect, state['batch_id'], chunk['chunk_id'])
        return


def update_from_job(job):
    """Copy a change from the video worker to the corresponding batch chunk."""
    batch_id = job.get('batch_id')
    if not batch_id:
        return
    with LOCK:
        state = _load(batch_id)
        row = None
        for chunk in state['chunks']:
            if chunk['job_id'] == job['job_id']:
                row = chunk
                break
        if row is None or row.get('excluded'):
            return
        is_active = state.get('active_chunk_id') == row['chunk_id']
        kits_just_confirmed = (
            state.get('shared_team_reference')
            and not state.get('team_reference')
            and is_active
            and all(job.get(field) for field in KIT_FIELDS)
        )
        if kits_just_confirmed:
            state['team_reference'] = {field: job[field] for field in KIT_FIELDS}
            state['teams'] = [job['team_a_name'], job['team_b_name']]

        # Save once per status or percentage change, instead of once per frame.
        same_status = row.get('status') == job['status']
        same_progress = row.get('progress_percent') == job.get('progress_percent')
        if not kits_just_confirmed and same_status and same_progress:
            return
        for field in ('status', 'stage', 'progress_percent', 'error', 'result', 'team_candidates'):
            row[field] = job.get(field)
        row['job'] = dict(job)
        if is_active and job['status'] in ('completed', 'failed'):
            state['active_chunk_id'] = None
        _save(state)
        _advance(state)


def _detect(batch_id, chunk_id):
    """Read the clock and either ask for kits or reuse the confirmed ones."""
    with LOCK:
        state = _load(batch_id)
        row = _chunk(state, chunk_id)
        if state.get('shared_team_reference') and state.get('active_chunk_id') != chunk_id:
            return
        reference = {}
        if state.get('team_reference'):
            for field in KIT_FIELDS:
                reference[field] = state['team_reference'][field]
        job_id = row['job_id']
        source = row['source']
    try:
        status = 'processing' if reference else 'detecting_teams'
        processing._set_job(job_id, status=status, stage='Reading match clock',
                            progress_percent=10, **reference)
        from scoreboard import paddle_ocr_fn
        try:
            engine = processing.model_cache.paddle_ocr()
            reader = paddle_ocr_fn(engine) if engine is not None else None
            clock = read_match_clock(source, reader)
        except Exception as exc:
            # Optional ordering evidence must never prevent event analysis.
            clock = None
            print(f'Match clock unavailable; using upload order: {exc}')
        with LOCK:
            row['clock'] = clock
            _save(state)
        if reference:
            processing._process_job(job_id)
        else:
            processing._detect_team_candidates(job_id)
    except Exception as exc:
        processing._set_job(job_id, status='failed', stage='Chunk needs attention', error=str(exc))


def _assemble_event_reels(batch_id, ordered):
    """Join category videos in the same order as the full match."""
    for event_type, filename in EVENT_REEL_FILES.items():
        inputs = []
        for row in ordered:
            path = processing.CLIP_DIR / row['job_id'] / filename
            if path.is_file():
                inputs.append(path)
                continue
            result = row.get('result') or {}
            events = result.get('events', [])
            if any((event.get('event') or event.get('eventType')) == event_type for event in events):
                # Never publish a partial reel. The player can use the original clips.
                inputs = []
                break
        # A single input already has a playable per-job URL.
        if len(inputs) < 2:
            continue
        target = _folder(batch_id) / filename
        temporary = target.with_suffix('.partial.mp4')
        try:
            combine_reels(inputs, temporary)
            temporary.replace(target)
        except (OSError, RuntimeError, subprocess.SubprocessError) as error:
            logging.warning('Using individual %s highlights for %s: %s', event_type, batch_id, error)


def _assemble(batch_id):
    """Join highlights outside the lock so the app can still request progress."""
    try:
        separate = separate_reels_enabled()
        with LOCK:
            state = _load(batch_id)
            if not batch_ready(state['chunks']):
                raise RuntimeError('Every included chunk must finish before assembly.')
            ordered = ordered_chunks(state['chunks'])
            state['order'] = [c['chunk_id'] for c in ordered]
            paths = []
            for row in ordered:
                result = row.get('result') or {}
                if result.get('reel'):
                    filename = 'reel.mp4'
                elif result.get('clips'):
                    # The exporter skips reel.mp4 when there is just one clip.
                    urls = {clip.get('url') for clip in result['clips']}
                    if not separate or len(urls) != 1:
                        raise RuntimeError(f"Chunk reel is missing for {row['name']}.")
                    filename = (urls.pop() or '').rsplit('/', 1)[-1]
                    if not re.fullmatch(r'[a-z0-9_-]+\.mp4', filename):
                        raise RuntimeError(f"Highlight is missing for {row['name']}.")
                else:
                    continue

                path = processing.CLIP_DIR / row['job_id'] / filename
                if not path.is_file():
                    raise RuntimeError(f"Highlight is missing for {row['name']}.")
                paths.append(path)
        destination = _folder(batch_id) / 'main-highlight.mp4'
        if paths:
            combine_reels(paths, destination)
            if separate:
                _assemble_event_reels(batch_id, ordered)
        with LOCK:
            state['status'] = 'completed'
            state['reel_url'] = f'/api/batches/{batch_id}/highlight' if paths else None
            state['error'] = None
            _save(state)
        # Completed/excluded sources are no longer needed. Failed chunks retain
        # their own isolated source until retried or explicitly excluded.
        for row in state['chunks']:
            source = Path(row['source']).resolve()
            if _folder(batch_id).resolve() in source.parents:
                source.unlink(missing_ok=True)
    except Exception as exc:
        with LOCK:
            state = _load(batch_id)
            state['status'] = 'assembly_failed'
            state['error'] = str(exc)
            _save(state)


# Upload and progress APIs. React sees the public fields only.
def _public(state):
    # Return the fields the results screen uses, without private upload paths.
    response = {}
    for field in ('batch_id', 'created_at', 'status', 'error', 'reel_url', 'order'):
        response[field] = state.get(field)

    chunks = []
    total = 0
    completed = 0
    for row in state['chunks']:
        chunk = {}
        for field in ('chunk_id', 'job_id', 'index', 'name', 'status', 'progress_percent',
                      'stage', 'clock', 'error', 'excluded', 'team_candidates', 'result'):
            chunk[field] = row.get(field)
        chunks.append(chunk)
        if not chunk['excluded']:
            total += 1
            if chunk['status'] == 'completed':
                completed += 1

    response['chunks'] = chunks
    response['total'] = total
    response['completed'] = completed
    response['shared_team_reference'] = bool(state.get('shared_team_reference'))
    response['ordering'] = 'Readable match clocks first; untimed chunks follow in upload order.'
    return response


def _create_chunk_job(state, chunk):
    """First uploads and retries both start with a fresh job in the queue."""
    job_id = processing._create_job(Path(chunk['source']), state.get('user_id'))
    with processing._jobs_lock:
        job = processing._jobs[job_id]
        # Copy shared form values from the batch to each video job.
        job['batch_id'] = state['batch_id']
        job['fixture_id'] = state.get('fixture_id')
        job['status'] = 'queued'
        chunk['job'] = dict(job)
    chunk['job_id'] = job_id


@router.post('', status_code=202)
async def submit_batch(
    videos: list[UploadFile] = File(...),
    user_id: int | None = Form(None),
    fixture_id: str | None = Depends(match_lineups.upload_selection),
):
    # UploadScreen.jsx sends one "videos" form entry for each file.
    flags = load_features()
    if not flags.get('batch_uploads', True):
        raise HTTPException(409, 'Multiple-video uploads are disabled.')
    if not 2 <= len(videos) <= MAX_CHUNKS:
        raise HTTPException(422, f'Choose between 2 and {MAX_CHUNKS} chunks; use single upload for one video.')
    for video in videos:
        extension = Path(video.filename or '').suffix.lower()
        if extension not in {'.mp4', '.mov', '.avi', '.mkv'}:
            raise HTTPException(415, 'Use MP4, MOV, AVI or MKV files.')

    batch_id = str(uuid4())
    folder = _folder(batch_id)
    folder.mkdir(parents=True)
    # Save shared form values here once. _create_chunk_job uses them for every clip.
    state = {
        'batch_id': batch_id,
        'created_at': datetime.now(timezone.utc).isoformat(),
        'user_id': user_id,
        'status': 'processing',
        'chunks': [],
        'order': [],
        'reel_url': None,
        'error': None,
        'fixture_id': fixture_id,
        'shared_team_reference': True,
    }
    written = []
    try:
        for index, video in enumerate(videos):
            chunk_id = str(uuid4())
            name = Path(video.filename)
            path = folder / (chunk_id + name.suffix.lower())
            written.append(path)
            await _save_chunk_upload(video, path)
            state['chunks'].append({
                'chunk_id': chunk_id,
                'index': index,
                'name': name.name,
                'source': str(path),
                'status': 'queued',
                'stage': 'Waiting for an earlier video',
                'progress_percent': 0,
                'excluded': False,
                'clock': None,
                'result': None,
                'error': None,
            })
        # No processing starts until all files have been validated and received.
        with LOCK:
            for chunk in state['chunks']:
                _create_chunk_job(state, chunk)
            _save(state)
            _advance(state)
        return {'batch_id': batch_id, 'status': 'processing'}
    except Exception:
        for path in written:
            path.unlink(missing_ok=True)
        raise
    finally:
        for video in videos:
            await video.close()


async def _save_chunk_upload(video, path):
    """Read 1 MB at a time so a long video never fills memory."""
    size = 0
    with path.open('wb') as handle:
        while True:
            data = await video.read(1024 * 1024)
            if not data:
                break
            size += len(data)
            if size > processing.MAX_UPLOAD_BYTES:
                raise HTTPException(413, f'{video.filename} exceeds 2 GB.')
            handle.write(data)
    if not size:
        raise HTTPException(422, 'Empty videos are not supported.')


def _includes_match(batch, match_id):
    for chunk in batch['chunks']:
        if chunk.get('excluded'):
            continue
        result = chunk.get('result') or {}
        if result.get('match_id') == match_id:
            return True
    return False


@router.get('')
def list_batches(match_id: int | None = None):
    with LOCK:
        batches = sorted(STATES.values(), key=lambda batch: batch['created_at'], reverse=True)
        response = []
        for batch in batches:
            if match_id is not None and not _includes_match(batch, match_id):
                continue
            response.append({
                'batch_id': batch['batch_id'],
                'created_at': batch['created_at'],
                'status': batch['status'],
                'chunks': len(batch['chunks']),
                'reel_url': batch.get('reel_url'),
            })
        return response


@router.get('/{batch_id}')
def batch_status(batch_id: str):
    with LOCK:
        state = _load(batch_id)
        return _public(state)


@router.post('/{batch_id}/chunks/{chunk_id}/teams', status_code=202)
def confirm_chunk(batch_id: str, chunk_id: str, payload: TeamConfirmationRequest):
    with LOCK:
        state = _load(batch_id)
        row = _chunk(state, chunk_id)
        if row.get('excluded') or state['status'] != 'processing':
            raise HTTPException(409, 'This chunk is not awaiting analysis.')
        legacy_names = None
        if state.get('shared_team_reference'):
            if state.get('active_chunk_id') != chunk_id or state.get('team_reference'):
                raise HTTPException(409, 'Confirm the teams on the first included video.')
        else:
            # Older batches confirmed the same two teams on every chunk.
            legacy_names = processing._confirmed_team_names(payload)
            if state.get('teams') and set(legacy_names) != set(state['teams']):
                raise HTTPException(422, 'All chunks in a batch must belong to the same two teams. Kit order may differ.')

        job_id = row['job_id']
        answer = processing.confirm_teams(job_id, payload, None)
        if legacy_names is not None:
            state['teams'] = list(legacy_names)
        update_from_job(processing._job_snapshot(job_id))
        if legacy_names is not None:
            _save(state)
        return answer


@router.post('/{batch_id}/chunks/{chunk_id}/retry', status_code=202)
def retry_chunk(batch_id: str, chunk_id: str):
    with LOCK:
        state = _load(batch_id)
        row = _chunk(state, chunk_id)
        if row['status'] != 'failed' or row.get('excluded') or state['status'] != 'processing':
            raise HTTPException(409, 'Only a failed included chunk can be retried.')
        if _recover_saved_match(row):
            _save(state)
            _advance(state)
            return {'status': 'completed'}
        if not Path(row['source']).is_file():
            raise HTTPException(409, 'Source video is unavailable; upload a new batch.')
        _create_chunk_job(state, row)
        row.update(status='queued', stage='Queued for retry', error=None, result=None,
                   progress_percent=0, team_candidates=None, clock=None)
        _save(state)
        if state.get('shared_team_reference'):
            _advance(state)
        else:
            processing.job_queue.submit(_detect, batch_id, chunk_id)
        return {'status': 'queued'}


@router.post('/{batch_id}/chunks/{chunk_id}/exclude')
def exclude_chunk(batch_id: str, chunk_id: str):
    with LOCK:
        state = _load(batch_id)
        row = _chunk(state, chunk_id)
        if state['status'] != 'processing' or row['status'] != 'failed' or row.get('excluded'):
            raise HTTPException(409, 'Only a failed chunk can be excluded.')
        if sum(not c.get('excluded') for c in state['chunks']) <= 1:
            raise HTTPException(409, 'Keep at least one included chunk.')
        row['excluded'] = True
        _save(state)
        _advance(state)
        return {'status': 'excluded'}


@router.post('/{batch_id}/retry-highlight', status_code=202)
def retry_highlight(batch_id: str):
    with LOCK:
        state = _load(batch_id)
        if state['status'] != 'assembly_failed':
            raise HTTPException(409, 'Highlight assembly has not failed.')
        state['status'] = 'processing'
        _schedule_if_ready(state)
        return {'status': state['status']}


# History shows one match for the whole batch.
def _history_item(state):
    # Batch timestamps and naive SQL match dates are both recorded in UTC.
    created = datetime.fromisoformat(state['created_at'])
    if created.tzinfo is not None:
        created = created.astimezone(timezone.utc).replace(tzinfo=None)
    return {
        'batchId': state['batch_id'],
        'matchDate': created,
        'userId': state.get('user_id'),
        'location': 'Uploaded videos',
        'status': state['status'],
    }


def grouped_history(saved_rows, user_id=None):
    """One entry per upload. A SQL commit can precede a chunk's saved result."""
    # Local history corrections map duplicate batch/job UUIDs to a kept batch.
    # Keep hidden duplicates hidden after the user deletes the visible card.
    try:
        duplicates = json.loads((ROOT / 'history-duplicates.json').read_text(encoding='utf-8'))
    except FileNotFoundError:
        duplicates = {}
    child_jobs = set()
    child_matches = set()
    batches = {}
    with LOCK:
        for state in STATES.values():
            for row in state['chunks']:
                if row.get('job_id'):
                    child_jobs.add(row['job_id'])
                result = row.get('result') or {}
                match_id = result.get('match_id')
                if match_id is not None:
                    child_matches.add(match_id)
            if state['status'] != 'completed':
                continue
            if user_id is not None and state.get('user_id') != user_id:
                continue
            batches[state['batch_id']] = _history_item(state)

        hidden_by = set(batches)
        if user_id is None and duplicates:
            for marker in ROOT.glob('*/state.deleted'):
                hidden_by.add(marker.parent.name)

    # Add one card for each visible batch, then the remaining single videos.
    history = []
    for batch_id, item in batches.items():
        if duplicates.get(batch_id) not in hidden_by:
            history.append(item)

    for job_id, item in saved_rows:
        if job_id in child_jobs or item['matchId'] in child_matches:
            continue
        if duplicates.get(job_id) in hidden_by:
            continue
        history.append(item)
    return sorted(history, key=lambda item: item['matchDate'], reverse=True)


def _completed_matches(batch_id):
    """Read the same ordered SQL matches for both the results page and the recap."""
    with LOCK:
        state = _load(batch_id)
        if state['status'] != 'completed' or not batch_ready(state['chunks']):
            raise HTTPException(409, 'Wait for all included chunks to finish.')
        # Use the same clip order as the saved reel for both the page and its text.
        chunks = ordered_chunks(state['chunks'])
        if state.get('order'):
            by_id = {}
            for chunk in chunks:
                by_id[chunk['chunk_id']] = chunk

            # Skip excluded clips. Every included clip must appear exactly once.
            ordered = {}
            for chunk_id in state['order']:
                if chunk_id not in by_id:
                    continue
                if chunk_id in ordered:
                    raise HTTPException(409, 'The saved playback order is incomplete.')
                ordered[chunk_id] = by_id[chunk_id]
            if len(ordered) != len(by_id):
                raise HTTPException(409, 'The saved playback order is incomplete.')
            chunks = ordered.values()

        # Each clip points to one SQL match. Read its details after releasing the lock.
        match_ids = []
        for chunk in chunks:
            result = chunk.get('result') or {}
            match_id = result.get('match_id')
            if match_id is None:
                raise HTTPException(409, 'A chunk has no saved match results.')
            match_ids.append(match_id)
        metadata = _history_item(state)
        reel_url = state.get('reel_url')
    matches = []
    with processing.SessionLocal() as db:
        for match_id in match_ids:
            matches.append(processing.get_match_summary(match_id, db))
    return metadata, reel_url, matches


def _event_order(event):
    # False sorts before True, so timed events come first. IDs break ties.
    seconds = event['timeSec']
    missing_time = seconds is None
    return missing_time, seconds, event['eventId']


@router.get('/{batch_id}/match')
def combined_match(batch_id: str):
    """Merge the scores and events of all included chunks for Match Summary."""
    metadata, reel_url, matches = _completed_matches(batch_id)
    separate = separate_reels_enabled()
    reel_urls = {}
    if separate:
        for kind, filename in EVENT_REEL_FILES.items():
            if (_folder(batch_id) / filename).is_file():
                reel_urls[kind] = f'/api/batches/{batch_id}/highlight/{kind}'
    teams = {}
    plays = {}
    players = {}
    events = []
    occurrences = []
    for match in matches:
        for team in match['teams']:
            team_id = team['teamId']
            if team_id not in teams:
                teams[team_id] = team

        # A team can have a different play ID in each chunk. Use the first
        # one throughout the combined response so events link to the right team.
        play_ids = {}
        for play in match['play']:
            team_id = play['teamId']
            if team_id not in plays:
                plays[team_id] = {'teamId': team_id, 'playId': play['playId'], 'score': 0}
            plays[team_id]['score'] += play['score'] or 0
            play_ids[play['playId']] = plays[team_id]['playId']

        for player in match['players']:
            player_id = player['playerId']
            if player_id not in players:
                players[player_id] = player

        # Keep the original match ID so passes from two clips cannot be linked.
        ordered = sorted(match['events'], key=_event_order)
        for event in ordered:
            item = dict(event)
            item['sourceMatchId'] = match['match']['matchId']
            event_type = event.get('eventType')
            if event_type in reel_urls:
                item['typeReelUrl'] = reel_urls[event_type]
            events.append(item)
        for row in match['occurBy']:
            occurrence = dict(row)
            occurrence['playId'] = play_ids.get(row['playId'])
            occurrences.append(occurrence)
    return {
        'batchId': batch_id,
        'match': metadata,
        'reelUrl': reel_url,
        'separateGoalFoulReels': separate,
        'teams': list(teams.values()),
        'play': list(plays.values()),
        'events': events,
        'occurBy': occurrences,
        'players': list(players.values()),
    }


@router.get('/{batch_id}/written-summary')
def read_batch_summary(batch_id: str, team: str | None = None):
    flags = load_features(log=False)
    if not flags["save_written_summary"]:
        return {"summary": None}
    team = written_summary.selected_team(team, flags)
    with processing.SessionLocal() as db:
        saved = written_summary.find_saved_summary(db, team, batch_id=batch_id)
        if not saved:
            return {"summary": None}
        return {"summary": saved.summary_text}


@router.post('/{batch_id}/written-summary')
def write_batch_summary(batch_id: str, team: str | None = None):
    _, _, matches = _completed_matches(batch_id)
    flags = load_features(log=False)
    team = written_summary.selected_team(team, flags, matches)
    if team:
        team_matches = []
        for match in matches:
            team_matches.append(written_summary.for_team(match, team))
        matches = team_matches

    paragraph = written_summary.generate_batch_summary(matches)
    if flags["save_written_summary"]:
        # A user could have deleted the batch while Gemma was writing.
        with LOCK:
            _load(batch_id)
            with processing.SessionLocal.begin() as db:
                written_summary.save_summary(db, paragraph, team, batch_id=batch_id)
    return {'batch_id': batch_id, 'model': written_summary.MODEL, 'summary': paragraph}


@router.get('/{batch_id}/highlight/{event_type}')
def event_highlight(batch_id: str, event_type: str):
    if event_type not in EVENT_REEL_FILES or not separate_reels_enabled():
        raise HTTPException(404, 'Highlight not found.')
    with LOCK:
        state = _load(batch_id)
        path = _folder(batch_id) / EVENT_REEL_FILES[event_type]
        if state['status'] != 'completed' or not path.is_file():
            raise HTTPException(404, 'Highlight not found.')
    return FileResponse(path, media_type='video/mp4')


@router.get('/{batch_id}/highlight')
def highlight(batch_id: str):
    with LOCK:
        state = _load(batch_id)
        if state['status'] != 'completed' or not state.get('reel_url'):
            raise HTTPException(409, 'The combined highlight is not available yet.')
    return FileResponse(_folder(batch_id) / 'main-highlight.mp4', media_type='video/mp4')


def _restore_kit_reference(state):
    """Replace redundant kit prompts in batches saved by the per-clip workflow."""
    if state['status'] != 'processing':
        return
    first = None
    for row in state['chunks']:
        if not row.get('excluded'):
            first = row
            break
    if first is None:
        return
    if not state.get('team_reference'):
        job = first.get('job') or {}
        if all(job.get(key) for key in KIT_FIELDS):
            state['team_reference'] = {key: job[key] for key in KIT_FIELDS}
        elif first['status'] == 'completed':
            # Old records without confirmed colors cannot identify the other kits.
            return
    state['shared_team_reference'] = True
    for row in state['chunks']:
        if row.get('excluded') or not row.get('job') or row['status'] != 'awaiting_team_confirmation':
            continue
        if row is first and not state.get('team_reference'):
            continue
        changes = dict(status='queued', stage='Waiting to use the confirmed kits',
                       progress_percent=0, team_candidates=None)
        row.update(changes)
        row['job'].update(changes)


def _recover_interrupted_deletes():
    # An empty marker means the deletion finished. A nonempty one holds
    # the original state if the server stopped during the SQL transaction.
    for marker in ROOT.glob('*/state.deleted'):
        try:
            if not marker.stat().st_size:
                continue
            state = json.loads(marker.read_text(encoding='utf-8'))
            first = next(chunk for chunk in state['chunks'] if not chunk.get('excluded'))
            with processing.SessionLocal() as db:
                query = text("SELECT match_id FROM matches WHERE job_id = :job_id")
                saved = db.execute(query, {"job_id": first["job_id"]}).scalar()
            if saved is None:
                marker.write_bytes(b'')
            else:
                marker.rename(marker.with_name('state.json'))
        except (OSError, ValueError, KeyError, StopIteration) as exc:
            logging.warning("Could not recover batch %s: %s", marker.parent.name, exc)


def restore_batches():
    """Restore pending confirmations and mark interrupted work for retry."""
    with LOCK:
        _recover_interrupted_deletes()
        for path in ROOT.glob('*/state.json'):
            try:
                state = json.loads(path.read_text(encoding='utf-8'))
                _restore_kit_reference(state)
                waiting_chunk_id = None
                for row in state['chunks']:
                    if row.get('excluded'):
                        continue
                    job = row.get('job')
                    waiting = row['status'] == 'awaiting_team_confirmation'
                    queued = state.get('shared_team_reference') and row['status'] == 'queued'
                    if job and (waiting or queued):
                        with processing._jobs_lock:
                            processing._jobs[job['job_id']] = job
                        if waiting and waiting_chunk_id is None and state.get('shared_team_reference'):
                            waiting_chunk_id = row['chunk_id']
                    elif row['status'] not in ('completed', 'failed'):
                        if not _recover_saved_match(row):
                            row.update(status='failed', error='Server restarted during analysis. Retry this chunk.')
                if state['status'] == 'assembling':
                    state.update(status='assembly_failed', error='Server restarted during highlight assembly. Retry assembly.')
                if state.get('shared_team_reference'):
                    state['active_chunk_id'] = waiting_chunk_id
                _save(state)
                _advance(state)
            except (OSError, ValueError, KeyError) as exc:
                print(f'Could not restore batch {path.parent.name}: {exc}')
