import importlib.util
from datetime import date, timedelta
from pathlib import Path
import unittest

spec = importlib.util.spec_from_file_location('mvp_prophet', Path(__file__).resolve().parents[1] / 'scripts/build_mvp_v2_prophet.py')
module = importlib.util.module_from_spec(spec)
spec.loader.exec_module(module)


class ProphetBoundaryTest(unittest.TestCase):
    def test_missing_duplicate_and_nonfinite_values_never_become_zero(self):
        valid = [{'date': '2026-01-01', 'status': 'complete', 'initial_quantity': 0},
                 {'date': '2026-01-02', 'status': 'complete', 'initial_quantity': 10}]
        self.assertEqual(module.checked_series(valid), [['2026-01-01', 0], ['2026-01-02', 10]])
        for rows in [valid + [valid[0]], [valid[0], dict(valid[1], date='2026-01-03')],
                     [dict(valid[0], initial_quantity=None)], [dict(valid[0], status='missing')],
                     [dict(valid[0], initial_quantity=float('nan'))]]:
            with self.assertRaises(ValueError):
                module.checked_series(rows)

    @unittest.skipUnless(importlib.util.find_spec("prophet"), "Install the forecast extra to test Prophet fitting")
    def test_real_prophet_fit_cannot_see_changed_target_period_and_preserves_spikes(self):
        series = [[(date(2026, 1, 1)+timedelta(days=i)).isoformat(), float(i % 7 == 0)*3+1] for i in range(70)]
        start = series[-14][0]
        before = module.fit_window(series, start, dict(series))
        changed = [[d, 100. if d >= start else y] for d, y in series]
        after = module.fit_window(changed, start, dict(changed))
        self.assertEqual([p['prediction'] for p in before['points']], [p['prediction'] for p in after['points']])
        self.assertEqual(after['actual_total'], 1400.)
        self.assertLess(after['training_end'], after['start'])
        self.assertEqual(len(after['points']), 14)


if __name__ == '__main__':
    unittest.main()
