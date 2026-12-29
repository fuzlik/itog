"""Timing tests use no audio files or installed speech model."""
from pathlib import Path
import runpy
from types import SimpleNamespace
import unittest

speech = runpy.run_path(str(Path(__file__).resolve().parents[1] / 'server/transcribe.py'))
rate = speech['RATE']
phrase = 'Решили оставить сайт. Анна пришлёт отчёт. Кто проверит?'


def lines(tokens, times):
    result = SimpleNamespace(text=phrase, tokens=tokens, timestamps=times)
    return [(speech['timestamp'](sample), text) for sample, text in
            speech['timed_lines'](result, rate * 3600, rate * 12)]


class TimingTest(unittest.TestCase):
    def test_sentences_with_pauses_keep_their_own_offsets(self):
        first, second = phrase.index('Анна'), phrase.index('Кто')
        times = [.05 * i + (2 if i >= first else 0) + (3 if i >= second else 0) for i in range(len(phrase))]
        self.assertEqual(lines(list(phrase), times), [
            ('01:00:00', 'Решили оставить сайт.'),
            ('01:00:02', 'Анна пришлёт отчёт.'),
            ('01:00:06', 'Кто проверит?'),
        ])

    def test_keep_one_span_without_a_reliable_pause(self):
        tokens = list(phrase)
        continuous = [i / 10 for i in range(len(phrase))]
        for args in [([], []), ([], continuous), (tokens, continuous), (tokens, [float('nan')] * len(phrase))]:
            self.assertEqual(lines(*args), [('01:00:00', phrase)])


if __name__ == '__main__':
    unittest.main()
