import type { Table } from 'dexie';
import type { Anomaly, Band, BillLine, CustomerClass, ReadingFlag, RequestType } from '@tapwise/shared';
import { BASE_STORES, BaseDb, type Pending } from './base';

export interface Zone { id: string; code: string; name: string; currency: 'USD' | 'CDF' | 'EUR' | 'XAF' }
export interface TariffRow { id: string; customerClass: CustomerClass; fixedCharge: number; bands: Band[]; sewerBps: number; vatBps: number }
export interface Account extends Pending {
  id: string; code: string; zoneCode: string; bookCode: string; walkOrder: number; customerClass: CustomerClass; sewerConnected: boolean;
  dialDigits: number; lastValue: number; lastPeriod: string | null; avgM3: number; billedMonths: number; credit: number;
  status: 'ACTIVE' | 'DISCONNECTED'; arrears: number; oldestDueOn: string | null;
}
export interface Reading extends Pending { id: string; accountCode: string; zoneCode: string; period: string; readOn: string; flag: ReadingFlag; value: number | null; m3: number; rollover: boolean; estimated: boolean; anomaly: Anomaly }
export interface Bill { id: string; accountCode: string; zoneCode: string; period: string; m3: number; estimated: boolean; lines: BillLine[]; total: number; paid: number; dueOn: string }
export interface Payment extends Pending { id: string; accountCode: string; zoneCode: string; amount: number; channel: string; reference: string; paidOn: string; creditAdded?: number }
export interface Kiosk { id: string; code: string; zoneCode: string; pricePerLitre: number; lastClosingLitres: number }
export interface KioskDay extends Pending { id: string; kioskCode: string; zoneCode: string; day: string; dispensed?: number; sold?: number; lossBps?: number; variance?: number; status?: string; lossAlert?: boolean }
export interface ServiceRequest extends Pending { id: string; type: RequestType; zoneCode: string; accountCode: string | null; siteRef: string; status: string; openedOn: string; history: Array<{ status: string; on: string; by: string }> }
export interface Production { id: string; zoneCode: string; period: string; producedM3: number }

class TapwiseDb extends BaseDb {
  declare zones: Table<Zone, string>;
  declare tariffs: Table<TariffRow, string>;
  declare accounts: Table<Account, string>;
  declare readings: Table<Reading, string>;
  declare bills: Table<Bill, string>;
  declare payments: Table<Payment, string>;
  declare kiosks: Table<Kiosk, string>;
  declare kioskDays: Table<KioskDay, string>;
  declare requests: Table<ServiceRequest, string>;
  declare production: Table<Production, string>;

  constructor() {
    super('tapwise');
    this.version(1).stores({
      ...BASE_STORES,
      zones: 'id',
      tariffs: 'id',
      accounts: 'id, zoneCode, [zoneCode+bookCode]',
      readings: 'id, accountCode, [zoneCode+period]',
      bills: 'id, accountCode, zoneCode',
      payments: 'id, accountCode, [zoneCode+paidOn]',
      kiosks: 'id, zoneCode',
      kioskDays: 'id, kioskCode',
      requests: 'id, zoneCode, status',
      production: 'id, zoneCode',
    });
  }
}

export const db = new TapwiseDb();

export const ENTITY_TABLES: Record<string, string> = {
  zone: 'zones',
  tariff: 'tariffs',
  account: 'accounts',
  reading: 'readings',
  bill: 'bills',
  payment: 'payments',
  kiosk: 'kiosks',
  kioskDay: 'kioskDays',
  request: 'requests',
  production: 'production',
};
