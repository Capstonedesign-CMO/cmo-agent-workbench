"""Forecast metric tests run without optional model-training libraries."""
import unittest
from cmo_context.forecast_evaluation import errors, TEST_CUTS as CUTS

def row(a,p,lo=None,hi=None):return dict(product_id='x',cut=138,actual=a,prediction=p,lower=lo,upper=hi)
class ForecastMetrics(unittest.TestCase):
 def test_zero_demand_does_not_create_wape(self):self.assertIsNone(errors([row(0,1)])['wape'])
 def test_daily_error_not_hidden_by_total_cancellation(self):
  d=errors([row(0,1),row(2,1)]);self.assertEqual(d['mae'],1);self.assertEqual(d['period_total_mae'],0)
 def test_interval_coverage_uses_actual(self):self.assertEqual(errors([row(2,2,0,1),row(0,2,0,1)])['coverage_80'],.5)
 def test_disjoint_holdouts(self):
  windows=[set(range(c,c+14)) for c in CUTS];self.assertTrue(all(not a.intersection(b) for i,a in enumerate(windows) for b in windows[i+1:]));self.assertEqual(max(windows[-1]),179)
if __name__=='__main__':unittest.main()
