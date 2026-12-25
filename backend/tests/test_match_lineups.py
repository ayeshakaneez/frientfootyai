import tempfile
import unicodedata
import unittest
from pathlib import Path

from backend import match_lineups as ml


FINAL = "world-cup-2022-final"


class MatchLineupTests(unittest.TestCase):
    def setUp(self):
        directory = tempfile.TemporaryDirectory()
        self.addCleanup(directory.cleanup)
        self.video = Path(directory.name) / "Argentina_France.mp4"
        self.video.write_bytes(b"An unrelated upload with the same team names")

    def test_selected_final_has_match_day_shirt_numbers(self):
        fixture = ml.for_video(self.video, FINAL, "Argentina", "France")
        self.assertIsNotNone(fixture)
        france = {player["jersey_no"]: player["name"] for player in ml.squad(fixture, "France")}
        for number, surname in [(11, "dembele"), (7, "griezmann")]:
            with self.subTest(number=number):
                name = unicodedata.normalize("NFKD", france[number]).casefold()
                self.assertIn(surname, "".join(letter for letter in name if not unicodedata.combining(letter)))

    def test_kit_order_does_not_change_the_selected_lineup(self):
        home_first = ml.for_video(self.video, FINAL, "Argentina", "France")
        away_first = ml.for_video(self.video, FINAL, "France", "Argentina")
        self.assertIsNotNone(away_first)
        for team in ("Argentina", "France"):
            with self.subTest(team=team):
                self.assertTrue(ml.squad(home_first, team))
                self.assertEqual(ml.squad(away_first, team), ml.squad(home_first, team))

    def test_unrelated_upload_of_same_teams_keeps_default_rosters(self):
        self.assertIsNone(ml.for_video(self.video, None, "Argentina", "France"))

    def test_unknown_selection_is_rejected(self):
        with self.assertRaises(ValueError):
            ml.validate_selection("unknown-fixture")

    def test_selected_fixture_must_match_both_teams(self):
        with self.assertRaises(ValueError):
            ml.for_video(self.video, FINAL, "Brazil", "France")


if __name__ == "__main__":
    unittest.main()
