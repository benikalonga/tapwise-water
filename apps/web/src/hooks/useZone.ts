import { useLiveQuery } from 'dexie-react-hooks';
import { formatMinor } from '@tapwise/shared';
import { db } from '../db/local';
import { useScope } from './useScope';

export const today = () => new Date().toISOString().slice(0, 10);
export const thisPeriod = () => today().slice(0, 7);

/** The zone this device works in, plus a currency formatter. */
export function useZone() {
  const scope = useScope();
  const zone = useLiveQuery(() => db.zones.get(scope.code), [scope.code]);
  const fmt = (n: number) => formatMinor(n, zone?.currency ?? 'USD');
  return { ...scope, zone, fmt };
}
