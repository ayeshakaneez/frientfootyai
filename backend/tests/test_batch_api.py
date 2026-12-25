"""Batch lifecycle tests with isolated storage/queue; no SQL or ML execution."""
import importlib
import importlib.util
import json
from pathlib import Path
import tempfile
import threading
from types import ModuleType, SimpleNamespace
import unittest
from unittest.mock import patch
from uuid import uuid4

from fastapi import FastAPI
from fastapi.testclient import TestClient


class BatchApiTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.addCleanup(self.temp.cleanup)
        fake = ModuleType('backend.routers.processing')
        fake.PROJECT_ROOT = Path(self.temp.name)
        fake.CLIP_DIR = fake.PROJECT_ROOT / 'clips'
        fake.MAX_UPLOAD_BYTES = 1024
        fake._jobs = {}
        fake._jobs_lock = threading.Lock()
        self.tasks = []
        fake.job_queue = SimpleNamespace(submit=lambda fn, *args: self.tasks.append((fn, args)))
        def create(path, user):
            job_id = str(uuid4())
            fake._jobs[job_id] = dict(job_id=job_id, status='uploaded', video_path=str(path), user_id=user)
            return job_id
        fake._create_job = create
        fake._job_snapshot = lambda job: dict(fake._jobs[job])
        fake._confirmed_team_names = lambda payload: (payload.team_1_name, payload.team_2_name)
        fake._process_job = lambda job: None
        fake.model_cache = SimpleNamespace(paddle_ocr=lambda: None)
        def confirm(job, payload, background):
            if fake._jobs[job]['status'] != 'awaiting_team_confirmation':
                from fastapi import HTTPException
                raise HTTPException(409, 'Not awaiting confirmation')
            fake._jobs[job].update(status='queued', stage='Team names confirmed', progress_percent=14,
                team_a_name=payload.team_1_name, team_a_color='#0000FF',
                team_b_name=payload.team_2_name, team_b_color='#FF0000')
            fake.job_queue.submit(fake._process_job, job)
            return {'job_id':job, 'status':'queued'}
        fake.confirm_teams = confirm
        package = importlib.import_module('backend.routers')
        spec = importlib.util.spec_from_file_location('backend.routers._batch_test', Path(__file__).parents[1] / 'backend/routers/batches.py')
        module = importlib.util.module_from_spec(spec)
        with patch.object(package, 'processing', fake, create=True):
            spec.loader.exec_module(module)
        self.b = module
        self.p = fake
        def set_job(job_id, **values):
            fake._jobs[job_id].update(values)
            module.update_from_job(fake._jobs[job_id])
        fake._set_job = set_job
        fake._detect_team_candidates = lambda job_id: set_job(
            job_id, status='awaiting_team_confirmation', progress_percent=13)
        app = FastAPI()
        app.include_router(module.router)
        self.client = TestClient(app)
        self.addCleanup(self.client.close)

    def upload(self):
        response = self.client.post('/api/batches', files=[('videos', ('later.mp4', b'later', 'video/mp4')), ('videos', ('earlier.mp4', b'earlier', 'video/mp4'))])
        self.assertEqual(response.status_code, 202, response.text)
        batch_id = response.json()['batch_id']
        return self.b._load(batch_id)

    def complete(self, state, row, clock=None):
        path = self.p.CLIP_DIR / row['job_id'] / 'reel.mp4'
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_bytes(b'reel')
        row['clock'] = clock
        job = self.p._jobs[row['job_id']]
        job.update(status='completed', progress_percent=100, result={'events': [], 'reel': {'url': 'reel'}, 'match_id': row['index'] + 1})
        self.b.update_from_job(job)

    def test_wait_order_assembly_and_persistence(self):
        state = self.upload()
        a,b = state['chunks']
        self.complete(state,a,dict(period=2,seconds=4200,label='70:00'))
        self.assertEqual(state['status'], 'processing')
        self.assertEqual(self.client.get(f"/api/batches/{state['batch_id']}/highlight").status_code,409)
        self.complete(state,b,dict(period=1,seconds=600,label='10:00'))
        self.assertEqual(state['status'], 'assembling')
        paths=[]
        def render(inputs,destination):
            paths.extend(inputs)
            destination.write_bytes(b'final')
        with patch.object(self.b, 'combine_reels', render):
            self.b._assemble(state['batch_id'])
        self.assertEqual([p.parent.name for p in paths],[b['job_id'],a['job_id']])
        self.assertEqual(state['status'],'completed')
        self.assertTrue(all(not Path(c['source']).exists() for c in state['chunks']))
        self.b.STATES.clear()
        self.b.restore_batches()
        saved=self.client.get(f"/api/batches/{state['batch_id']}").json()
        self.assertEqual(saved['completed'],2)
        self.assertEqual(saved['order'],[b['chunk_id'],a['chunk_id']])
        self.assertEqual(self.client.get(saved['reel_url']).content,b'final')
        for row in (a, b):
            match_id = row['result']['match_id']
            listing = self.client.get('/api/batches', params={'match_id': match_id}).json()
            self.assertEqual([item['reel_url'] for item in listing], [saved['reel_url']])
        self.assertEqual(self.client.get('/api/batches?match_id=999').json(), [])

    def test_optional_reels_follow_match_order_and_switch(self):
        state = self.upload()
        a, b = state['chunks']
        self.complete(state, a, dict(period=2, seconds=4200))
        self.complete(state, b, dict(period=1, seconds=600))
        for row, marker in [(a, b'late'), (b, b'early')]:
            folder = self.p.CLIP_DIR / row['job_id']
            (folder / 'goals.mp4').write_bytes(marker)
        # One clip in this upload means the exporter omits its full reel.
        a['result'].update(reel=None, clips=[{'url': '/clips/goal-01.mp4'}])
        (self.p.CLIP_DIR / a['job_id'] / 'goal-01.mp4').write_bytes(b'one')

        def render(inputs, destination):
            destination.write_bytes(b''.join(path.read_bytes() for path in inputs))

        url = f"/api/batches/{state['batch_id']}/highlight"
        with patch.object(self.b, 'separate_reels_enabled', return_value=True), patch.object(self.b, 'combine_reels', render):
            self.b._assemble(state['batch_id'])
            self.assertEqual(self.client.get(url).content, b'reelone')
            self.assertEqual(self.client.get(url + '/goal').content, b'earlylate')
            self.assertEqual(self.client.get(url + '/foul').status_code, 404)
        with patch.object(self.b, 'separate_reels_enabled', return_value=False):
            self.assertEqual(self.client.get(url + '/goal').status_code, 404)
            self.assertEqual(self.client.get(url).content, b'reelone')

    def test_history_duplicates_only_collapse_when_the_kept_batch_is_visible(self):
        kept = self.upload()
        other = self.upload()
        kept.update(status='completed', user_id=2)
        other.update(status='completed', user_id=1)
        single_job = str(uuid4())
        single = {'matchId': 30, 'matchDate': self.b._history_item(kept)['matchDate']}
        unrelated = {**single, 'matchId': 42}
        rows = [(single_job, single), (other['chunks'][0]['job_id'], single), (str(uuid4()), unrelated)]
        duplicates = {other['batch_id']: kept['batch_id'], single_job: kept['batch_id']}
        (self.b.ROOT / 'history-duplicates.json').write_text(json.dumps(duplicates), encoding='utf-8')

        shared = self.b.grouped_history(rows)
        self.assertEqual([entry.get('batchId') for entry in shared if 'batchId' in entry], [kept['batch_id']])
        self.assertEqual([entry['matchId'] for entry in shared if 'matchId' in entry], [42])
        self.assertEqual(self.b.grouped_history([], user_id=1), [self.b._history_item(other)])

    def test_batch_summary_waits_for_completion(self):
        state = self.upload()
        url = f"/api/batches/{state['batch_id']}/written-summary"
        self.complete(state, state['chunks'][0])
        self.assertEqual(self.client.post(url).status_code, 409)
        self.complete(state, state['chunks'][1])
        self.assertEqual(state['status'], 'assembling')
        self.assertEqual(self.client.post(url).status_code, 409)

    def test_combined_match_has_one_scoreboard_and_an_ordered_event_list(self):
        state = self.upload()
        url = f"/api/batches/{state['batch_id']}/match"
        later, earlier = state['chunks']
        self.complete(state, later, dict(period=2, seconds=4800))
        self.assertEqual(self.client.get(url).status_code, 409)
        self.complete(state, earlier, dict(period=1, seconds=1200))
        with patch.object(self.b, 'combine_reels'):
            self.b._assemble(state['batch_id'])
        self.b.STATES.clear()

        def saved_match(mid, db):
            order = [10, 20] if mid == 2 else [20, 10]
            plays = [{'teamId': team, 'playId': 100 * mid + team,
                      'score': int(team == order[0])} for team in order]
            return {
                'match': {'matchId': mid}, 'teams': [{'teamId': team} for team in order],
                'play': plays, 'players': [{'playerId': 14}],
                'events': [{'eventId': mid * 10 + 2, 'eventType': 'goal', 'timeSec': 20},
                           {'eventId': mid * 10 + 1, 'eventType': 'foul', 'timeSec': 5}],
                'occurBy': [{'eventId': mid * 10 + 2, 'playId': plays[0]['playId']}],
            }

        with (patch.object(self.p, 'SessionLocal', create=True),
              patch.object(self.p, 'get_match_summary', side_effect=saved_match, create=True)):
            response = self.client.get(url)
        self.assertEqual(response.status_code, 200, response.text)
        data = response.json()
        self.assertEqual(data['batchId'], state['batch_id'])
        self.assertNotIn('matchId', data['match'])
        self.assertEqual(data['reelUrl'], state['reel_url'])
        self.assertEqual([e['eventId'] for e in data['events']], [21, 22, 11, 12])
        self.assertEqual([e['sourceMatchId'] for e in data['events']], [2, 2, 1, 1])
        self.assertEqual([(p['teamId'], p['score']) for p in data['play']], [(10, 1), (20, 1)])
        self.assertEqual([o['playId'] for o in data['occurBy']], [210, 220])
        self.assertEqual(data['players'], [{'playerId': 14}])

    def test_batch_summary_reads_saved_matches_in_highlight_order(self):
        response = self.client.post('/api/batches', files=[
            ('videos', (f'part{i}.mp4', b'video', 'video/mp4')) for i in range(5)
        ])
        self.assertEqual(response.status_code, 202, response.text)
        batch_id = response.json()['batch_id']
        state = self.b._load(batch_id)
        later, untimed_first, excluded, earlier, untimed_last = state['chunks']
        excluded.update(status='failed', excluded=True)
        self.complete(state, later, dict(period=2, seconds=4200, label='70:00'))
        self.complete(state, untimed_first)
        self.complete(state, earlier, dict(period=1, seconds=600, label='10:00'))
        self.complete(state, untimed_last)
        with patch.object(self.b, 'combine_reels'):
            self.b._assemble(batch_id)
        self.assertEqual(state['status'], 'completed')
        self.b.STATES.clear()

        matches = {i: {'match': {'matchId': i}, 'events': []} for i in (1, 2, 4, 5)}
        with (
            patch.object(self.p, 'SessionLocal', create=True) as session,
            patch.object(self.p, 'get_match_summary', create=True) as read,
            patch.object(self.b.written_summary, 'generate_batch_summary', return_value='Recap.') as generate,
        ):
            read.side_effect = lambda match_id, db: matches[match_id]
            response = self.client.post(f'/api/batches/{batch_id}/written-summary')
            self.assertEqual(response.status_code, 200, response.text)
            self.assertEqual(response.json(), {
                'batch_id': batch_id, 'model': self.b.written_summary.MODEL, 'summary': 'Recap.',
            })
            db = session.return_value.__enter__.return_value
            expected = [4, 1, 2, 5]
            self.assertEqual([call.args for call in read.call_args_list], [(i, db) for i in expected])
            generate.assert_called_once_with([matches[i] for i in expected])

    def test_failure_retry_exclusion_and_no_premature_reel(self):
        state=self.upload(); a,b=state['chunks']; self.complete(state,a)
        job=self.p._jobs[b['job_id']]; job.update(status='failed',error='bad decode')
        self.b.update_from_job(job)
        self.assertEqual(state['status'],'processing')
        self.assertTrue(Path(b['source']).exists())
        old=b['job_id']
        self.assertEqual(self.client.post(f"/api/batches/{state['batch_id']}/chunks/{b['chunk_id']}/retry").status_code,202)
        self.assertNotEqual(old,b['job_id'])
        job=self.p._jobs[b['job_id']]; job.update(status='failed',error='again')
        self.b.update_from_job(job)
        self.assertEqual(self.client.post(f"/api/batches/{state['batch_id']}/chunks/{b['chunk_id']}/exclude").status_code,200)
        self.assertEqual(state['status'],'assembling')

    def test_restart_preserves_confirmations_but_marks_interrupted_jobs_failed(self):
        state=self.upload(); a,b=state['chunks']
        for row,status in [(a,'awaiting_team_confirmation'),(b,'processing')]:
            job=self.p._jobs[row['job_id']]; job.update(status=status,progress_percent=13)
            self.b.update_from_job(job)
        self.b.STATES.clear(); self.p._jobs.clear(); self.b.restore_batches()
        state=self.b._load(state['batch_id'])
        self.assertEqual(state['chunks'][0]['status'],'awaiting_team_confirmation')
        self.assertIn(a['job_id'],self.p._jobs)
        self.assertEqual(state['chunks'][1]['status'],'failed')

    def test_legacy_batch_accepts_reversed_kit_order(self):
        state=self.upload()
        state.pop('shared_team_reference', None)
        state.pop('active_chunk_id', None)
        for row in state['chunks']:
            job=self.p._jobs[row['job_id']]; job.update(status='awaiting_team_confirmation',progress_percent=13)
            self.b.update_from_job(job)
        def confirm(row,first,second):
            return self.client.post(f"/api/batches/{state['batch_id']}/chunks/{row['chunk_id']}/teams",json={'team_1_name':first,'team_2_name':second})
        self.assertEqual(confirm(state['chunks'][0],'Blue','Red').status_code,202)
        self.assertEqual(confirm(state['chunks'][1],'Green','Blue').status_code,422)
        self.assertEqual(confirm(state['chunks'][1],'Red','Blue').status_code,202)

    def test_upload_validation_does_not_queue_partial_batch(self):
        response=self.client.post('/api/batches',files=[('videos',('ok.mp4',b'ok')),('videos',('big.mp4',b'x'*1025))])
        self.assertEqual(response.status_code,413)
        self.assertEqual(self.tasks,[])
        self.assertEqual(list(self.b.ROOT.glob('*/*.mp4')),[])

    def test_first_clip_confirms_kits_for_all_clips_including_a_retry_after_restart(self):
        response = self.client.post('/api/batches', files=[
            ('videos', (f'part{i}.mp4', b'video', 'video/mp4')) for i in range(3)
        ])
        self.assertEqual(response.status_code, 202, response.text)
        batch_id = response.json()['batch_id']
        state = self.b._load(batch_id)
        first, second, third = state['chunks']
        route = f'/api/batches/{batch_id}/chunks'
        names = {'team_1_name': 'Argentina', 'team_2_name': 'France'}
        reference = {'team_a_name': 'Argentina', 'team_a_color': '#0000FF',
                     'team_b_name': 'France', 'team_b_color': '#FF0000'}

        def run_next():
            worker, args = self.tasks.pop(0)
            worker(*args)

        with (patch.object(self.b, 'read_match_clock', return_value=None),
              patch.object(self.p, '_detect_team_candidates', wraps=self.p._detect_team_candidates) as photos,
              patch.object(self.p, '_process_job') as analyse):
            run_next()
            self.assertEqual([row['status'] for row in state['chunks']],
                             ['awaiting_team_confirmation', 'queued', 'queued'])
            self.assertEqual(self.client.post(f"{route}/{second['chunk_id']}/teams", json=names).status_code, 409)
            self.assertEqual(self.client.post(f"{route}/{first['chunk_id']}/teams", json=names).status_code, 202)
            run_next()
            self.complete(state, first)
            run_next()
            self.assertEqual({key: self.p._jobs[second['job_id']][key] for key in reference}, reference)

            self.p._set_job(second['job_id'], status='failed', error='bad decode')
            self.b.STATES.clear()
            self.p._jobs.clear()
            self.tasks.clear()
            self.b.restore_batches()
            state = self.b._load(batch_id)
            first, second, third = state['chunks']
            run_next()
            self.assertEqual({key: self.p._jobs[third['job_id']][key] for key in reference}, reference)
            self.assertEqual(self.client.post(f"{route}/{third['chunk_id']}/teams", json=names).status_code, 409)
            self.complete(state, third)
            self.assertEqual(self.client.post(f"{route}/{second['chunk_id']}/retry").status_code, 202)
            run_next()
            self.assertEqual({key: self.p._jobs[second['job_id']][key] for key in reference}, reference)
            self.complete(state, second)
            photos.assert_called_once_with(first['job_id'])
            self.assertEqual(analyse.call_count, 4)

    def test_restore_uses_saved_kits_for_an_existing_second_clip_prompt(self):
        state = self.upload()
        first, second = state['chunks']
        kits = dict(team_a_name='France', team_a_color='#203F53',
                    team_b_name='Argentina', team_b_color='#97B8C6')
        self.p._jobs[first['job_id']].update(kits)
        self.complete(state, first)
        self.p._set_job(second['job_id'], status='awaiting_team_confirmation', progress_percent=13)
        state.pop('shared_team_reference', None)
        state.pop('team_reference', None)
        self.b._save(state)
        self.b.STATES.clear()
        self.p._jobs.clear()
        self.tasks.clear()
        self.b.restore_batches()
        self.assertEqual(self.tasks, [(self.b._detect, (state['batch_id'], second['chunk_id']))])
        worker, args = self.tasks.pop()
        with (patch.object(self.b, 'read_match_clock', return_value=None),
              patch.object(self.p, '_detect_team_candidates') as photos,
              patch.object(self.p, '_process_job') as analyse):
            worker(*args)
        photos.assert_not_called()
        analyse.assert_called_once_with(second['job_id'])
        self.assertEqual({k: self.p._jobs[second['job_id']][k] for k in kits}, kits)

    def test_excluding_first_failed_clip_prompts_on_next_included_clip(self):
        state = self.upload()
        first, second = state['chunks']
        self.tasks.clear()
        self.p._set_job(first['job_id'], status='failed', error='Kits could not be detected')
        self.assertEqual(self.tasks, [])
        response = self.client.post(f"/api/batches/{state['batch_id']}/chunks/{first['chunk_id']}/exclude")
        self.assertEqual(response.status_code, 200)
        worker, args = self.tasks.pop(0)
        with patch.object(self.b, 'read_match_clock', return_value=None):
            worker(*args)
        self.assertEqual(second['status'], 'awaiting_team_confirmation')

    def test_assembly_failure_can_be_retried(self):
        state=self.upload()
        for row in state['chunks']: self.complete(state,row)
        with patch.object(self.b,'combine_reels',side_effect=RuntimeError('encoder failed')):
            self.b._assemble(state['batch_id'])
        self.assertEqual(state['status'],'assembly_failed')
        self.assertIsNone(state['reel_url'])
        self.assertEqual(self.client.post(f"/api/batches/{state['batch_id']}/retry-highlight").status_code,202)
        self.assertEqual(state['status'],'assembling')
