import unittest
from commentary import Word, find_mentions
from commentary.historical import historical_fouler
from main import _apply_commentary


def words(text):
    return [Word(7 + i * .2, 7.2 + i * .2, t) for i, t in enumerate(text.split())]


class HistoricalFoulTests(unittest.TestCase):
    teams = {1: 'Manchester United', 2: 'Chelsea'}

    def test_offender_from_actual_transcript_without_current_number(self):
        event = {'event': 'foul', 'frame': 175, 'team_id': 0}
        _apply_commentary([event], words('when Anthony makes the challenge'), [], 25, self.teams)
        self.assertEqual(event['team_name'], 'Manchester United')
        self.assertEqual(event['scorer']['player_name'], 'Antony')
        self.assertIsNone(event['scorer']['jersey_number'])
        self.assertEqual(event['scorer']['identity_source'], 'historical_commentary')

    def test_no_offender_phrase_no_assignment(self):
        self.assertIsNone(historical_fouler(7, words('Anthony passes the ball'), self.teams))

    def test_unselected_team_not_assigned(self):
        self.assertIsNone(historical_fouler(7, words('Anthony makes the challenge'), {1: 'Brentford', 2: 'Chelsea'}))

    def test_two_historical_affiliations_are_ambiguous(self):
        rows = [dict(name='Antony', aliases=['Anthony'], team=t, source='verified') for t in self.teams.values()]
        self.assertIsNone(historical_fouler(7, words('Anthony makes the challenge'), self.teams, records=rows))

    def test_current_opponent_affiliation_is_ambiguous(self):
        spoken = words('Antony makes the challenge')
        mentions = find_mentions(spoken, {2: [{'name': 'Antony', 'jersey_no': 7}]})
        self.assertIsNone(historical_fouler(7, spoken, self.teams, current_mentions=mentions))

    def test_outside_event_window_not_assigned(self):
        self.assertIsNone(historical_fouler(50, words('Anthony makes the challenge'), self.teams))
