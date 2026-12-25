import unittest
from types import SimpleNamespace
from unittest.mock import Mock, patch

from commentary.transcribe import transcribe_video


class SparseCommentaryTests(unittest.TestCase):
    def response(self, tokens):
        words = [SimpleNamespace(start=t, end=t + .2, word=word, probability=.9) for t, word in tokens]
        return [SimpleNamespace(words=words)], SimpleNamespace(language="en", duration=47)

    @patch("commentary.transcribe.extract_audio", return_value=True)
    def test_recovers_crowd_obscured_call_when_timed_speech_matches(self, _):
        known = [(1, "through"), (2, "touched"), (3, "Alvarez")]
        recovered = known + list(enumerate("he has won a penalty".split(), 10))
        model = Mock()
        model.transcribe.side_effect = [self.response(known), self.response(recovered)]
        words, _ = transcribe_video("clip", model)
        self.assertEqual(words[-1].text, "penalty")
        self.assertFalse(model.transcribe.call_args.kwargs["vad_filter"])

    @patch("commentary.transcribe.extract_audio", return_value=True)
    def test_unrelated_words_on_retry_do_not_replace_filtered_speech(self, _):
        known = [(1, "through"), (2, "touched"), (3, "Alvarez")]
        model = Mock()
        model.transcribe.side_effect = [self.response(known), self.response(
            list(enumerate("please like and subscribe to my new channel".split()))
        )]
        words, _ = transcribe_video("clip", model)
        self.assertEqual([w.text for w in words], [word for _, word in known])
