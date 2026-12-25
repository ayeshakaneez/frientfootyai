import unittest
from track_events.attribution import reconcile_events
from main import describe_event
from scorer_identifier import match_caption


class AttributionTests(unittest.TestCase):
    def test_persistence_cannot_silently_rename_a_player(self):
        from track_events.attribution import roster_name_agrees
        self.assertFalse(roster_name_agrees('Cole Palmer', 'Tom King'))
        self.assertTrue(roster_name_agrees('Vinícius Júnior', 'Vinicius Junior'))
        self.assertTrue(roster_name_agrees(None, 'Tom King'))
    def test_different_spoken_first_name_cannot_match_current_roster_surname(self):
        from commentary import Word, find_mentions
        squad = {1: [{'name': 'Jenson Jones', 'jersey_no': 48}]}
        self.assertEqual(find_mentions([Word(1, 2, 'Alfie'), Word(2, 3, 'Jones')], squad), [])
        self.assertEqual(find_mentions([Word(1, 2, 'Alfie'), Word(2, 3, 'Jones'), Word(3, 4, 'Alfie'), Word(4, 5, 'Jones')], squad), [])
        self.assertEqual(len(find_mentions([Word(1, 2, 'Now'), Word(2, 3, 'Jones')], squad)), 1)

    def test_fusion_updates_stale_scorer_team_even_if_event_team_is_already_correct(self):
        from types import SimpleNamespace
        from main import _improve_goal_scorers
        event = {'event': 'goal', 'frame': 475, 'team_id': 1, 'team_name': 'Chelsea',
                 'scorer': {'team_id': 2, 'team_name': 'Everton', 'track_id': 78}}
        identifier = SimpleNamespace(jersey_reader=SimpleNamespace(max_ocr_calls=0),
            identity_store=SimpleNamespace(players={}), identify_track=lambda _: {})
        _improve_goal_scorers([event], identifier, 'unused.mp4', 25, 720,
            team_squads={1: [{'name': 'Cole Palmer', 'jersey_no': 10}], 2: []},
            commentary_roles={id(event): {'scorer': {'team_id': 1, 'jersey_number': 10,
                'player_name': 'Cole Palmer', 'confidence': .95}}},
            team_names={1: 'Chelsea', 2: 'Everton'})
        self.assertEqual(event['scorer']['team_id'], 1)
        self.assertEqual(event['scorer']['team_name'], 'Chelsea')
        self.assertEqual(event['actors'][0]['team_id'], 1)

    def test_getting_up_before_scoring_is_not_an_assist(self):
        from commentary import Word, find_mentions, goal_roles
        squads = {1: [{'name': 'Cole Palmer', 'jersey_no': 10}, {'name': 'Teddy Sharman-Lowe', 'jersey_no': 28}]}
        text = "Palmer's picked himself up and he buried the penalty"
        words = [Word(18.5 + i * .2, 18.7 + i * .2, t) for i, t in enumerate(text.split())]
        mentions = find_mentions(words, squads)
        self.assertNotIn('passing', mentions[0].cues_after)
        self.assertEqual(goal_roles(19, 2, mentions, words)['scorer']['team_id'], 1)
        self.assertEqual(find_mentions([Word(1, 2, "They're")], squads), [])

    def test_passive_foul_requires_stable_possession_and_no_negation(self):
        from commentary import Word
        for text, possession, expected in [
            ('was he pushed over', [(f, 7, 1) for f in range(180, 201)], 2),
            ('not a foul was he pushed over', [(f, 7, 1) for f in range(180, 201)], 0),
            ('he commits a foul', [(f, 7, 1) for f in range(180, 201)], 0),
            ('was he pushed over', [(f, 7, f % 2 + 1) for f in range(180, 201)], 0),
            ('was he pushed over', [(200, 7, 1)], 0),
        ]:
            event = {'event': 'foul', 'frame': 200, 'team_id': 0}
            words = [Word(8 + i * .1, 8.1 + i * .1, t) for i, t in enumerate(text.split())]
            reconcile_events([event], {1: 'Blue', 2: 'Red'}, words, possession)
            self.assertEqual(event['team_id'], expected)

    def test_stadium_common_words_do_not_name_players(self):
        squad = [{'name': 'Tom King', 'jersey_no': 31}, {'name': 'Ben White', 'jersey_no': 4}]
        self.assertEqual(match_caption(['BORN IS THE KING', 'WHITE SHIRTS'], squad), [])
        self.assertEqual(match_caption(['TOM KING 90'], squad)[0][0]['jersey_no'], 31)
        self.assertEqual(match_caption(['TOM', 'BORN IS THE KING'], squad), [])

    def test_fouled_team_is_not_offending_team(self):
        victim = {'role': 'fouled', 'team_id': 1, 'team_name': 'Blue', 'player_name': 'Example', 'name_confidence': .925}
        event = {'event': 'foul', 'team_id': 0, 'actors': [victim]}
        reconcile_events([event], {1: 'Blue', 2: 'Red'})
        self.assertEqual(event['team_id'], 2)
        self.assertEqual(event['actors'][0]['role'], 'fouler')
        self.assertIsNone(event['scorer']['player_name'])
        self.assertIn('Red', describe_event(event))
        self.assertEqual(event['actors'][1], victim)

    def test_weak_victim_or_missing_second_team_stays_unknown(self):
        for confidence, teams in [(0.4, {1: 'Blue', 2: 'Red'}), (.95, {1: 'Blue'})]:
            event = {'event': 'foul', 'team_id': 0, 'actors': [{'role': 'fouled', 'team_id': 1, 'name_confidence': confidence}]}
            reconcile_events([event], teams)
            self.assertEqual(event['team_id'], 0)

    def test_explicit_fouler_has_priority_and_is_first(self):
        event = {'event': 'foul', 'actors': [{'role': 'fouled', 'team_id': 1}, {'role': 'fouler', 'team_id': 2, 'player_name': 'Offender'}]}
        reconcile_events([event], {1: 'Blue', 2: 'Red'})
        self.assertEqual(event['scorer']['player_name'], 'Offender')
        self.assertEqual(event['actors'][0]['role'], 'fouler')
