// The detail of the Feature on the run screen: asked again at each event about it, and now and then, as the worker
// words ages ("4m 20s ago") when it answers. Only the answer to the Feature in front is ever shown.
import { useEffect, useState } from 'react';
import { asDetail, type FeatureDetail } from '../../worker-client/index.js';
import { printPageError } from '../page-errors.js';
import { type Asked, useAsked } from '../shared/useAsked.js';

const AGES_MS = 30_000;

export function useDetail(address: string | undefined, run: string, revision: number): Asked<FeatureDetail> {
  const [ticks, setTicks] = useState(0);
  useEffect(() => {
    const timer = setInterval(() => setTicks((n) => n + 1), AGES_MS);
    return () => clearInterval(timer);
  }, []);
  const path = `/api/features/${run.split('/').map(encodeURIComponent).join('/')}`;
  // Both only go up, so their sum changes when either does.
  const detail = useAsked(address, path, asDetail, "a feature's details", revision + ticks, true);
  useEffect(() => {
    if (detail.problem !== undefined) printPageError(new Error(`a feature's details cannot be read: ${detail.problem}`));
  }, [detail.problem]);
  return detail;
}
