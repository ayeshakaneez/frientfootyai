import unittest
from batch_video import parse_clock, confirmed_clock, ordered_chunks, batch_ready


class BatchClockTests(unittest.TestCase):
    def test_clock_and_stoppage_time(self):
        self.assertEqual(parse_clock('SUN 0-0 HUL 72:14')['seconds'], 4334)
        self.assertEqual(parse_clock('45+2:08')['period'], 1)
        self.assertEqual(parse_clock('90+3:15')['seconds'], 5595)
        for text in ('3-2', '4:99', '999:10', '32+2:00', '12:00 13:00'):
            self.assertIsNone(parse_clock(text))

    def test_clock_needs_agreement_and_movement(self):
        a = dict(period=1, seconds=600, label='10:00', at=0, x=.1, y=.2)
        b = dict(a, seconds=602, at=2, label='10:02')
        self.assertEqual(confirmed_clock([a,b])['seconds'], 600)
        self.assertIsNone(confirmed_clock([a]))
        self.assertIsNone(confirmed_clock([a,dict(b,seconds=600)]))
        self.assertIsNone(confirmed_clock([a,dict(b,seconds=800)]))
        self.assertIsNone(confirmed_clock([a,dict(b,x=.8)]))

    def test_mixed_order_and_stoppage_before_next_half(self):
        chunks = [dict(index=0,clock=parse_clock('70:00')), dict(index=1,clock=None),
            dict(index=2,clock=parse_clock('45+5:00')), dict(index=3,clock=parse_clock('46:00')),
            dict(index=4,clock=None), dict(index=5,clock=parse_clock('10:00'))]
        self.assertEqual([c['index'] for c in ordered_chunks(chunks)], [5,2,3,0,1,4])
        self.assertEqual([c['index'] for c in ordered_chunks([dict(index=i,clock=None) for i in range(3)])], [0,1,2])

    def test_combined_highlight_waits_for_all_included_chunks(self):
        chunks = [dict(index=0,status='completed'),dict(index=1,status='processing')]
        self.assertFalse(batch_ready(chunks))
        chunks[1]['status']='failed'
        self.assertFalse(batch_ready(chunks))
        chunks[1]['excluded']=True
        self.assertTrue(batch_ready(chunks))
        self.assertEqual(len(ordered_chunks(chunks)), 1)
        self.assertFalse(batch_ready([]))

    def test_equal_clock_times_keep_upload_order(self):
        chunks=[dict(index=i,clock=parse_clock('10:00')) for i in (2,0,1)]
        self.assertEqual([c['index'] for c in ordered_chunks(chunks)], [0,1,2])
