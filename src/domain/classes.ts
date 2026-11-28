/**
 * Workers' compensation classification codes used by the synthetic book.
 *
 * Codes and titles follow the NCCI scheme. RATES ARE ILLUSTRATIVE: real loss costs and
 * rates are filed per state and per carrier, so these are round numbers chosen to keep the
 * relative hazard right (roofing is ~100x clerical), not values to price a real policy with.
 */

export type ClassInfo = {
  code: string;
  title: string;
  /** Illustrative manual rate per $100 of remuneration. */
  rate: number;
  family: 'office' | 'contractor' | 'service' | 'transport';
  /** Words in job posts, websites and permits that point at this class (the no-LLM baseline). */
  keywords: string[];
};

export const CLASSES: Record<string, ClassInfo> = {
  '8810': { code: '8810', title: 'Clerical Office Employees NOC', rate: 0.11, family: 'office', keywords: ['bookkeeper', 'receptionist', 'office manager', 'billing', 'administrative', 'data entry', 'scheduling coordinator'] },
  '8742': { code: '8742', title: 'Salespersons, Collectors or Messengers, Outside', rate: 0.32, family: 'office', keywords: ['account executive', 'outside sales', 'sales representative', 'estimator', 'business development'] },
  '5551': { code: '5551', title: 'Roofing, All Kinds', rate: 11.85, family: 'contractor', keywords: ['roofer', 'roofing', 'shingle', 'reroof', 'roof replacement', 'tear-off', 'steep pitch', 'gutter'] },
  '5645': { code: '5645', title: 'Carpentry, Detached One or Two Family Dwellings', rate: 7.1, family: 'contractor', keywords: ['carpenter', 'framing', 'framer', 'deck build', 'remodel', 'cabinet install', 'trim carpentry', 'installer', 'installation crew'] },
  '5190': { code: '5190', title: 'Electrical Wiring, Within Buildings', rate: 3.05, family: 'contractor', keywords: ['electrician', 'journeyman electrician', 'panel upgrade', 'wiring', 'ev charger install'] },
  '5183': { code: '5183', title: 'Plumbing NOC', rate: 3.35, family: 'contractor', keywords: ['plumber', 'plumbing', 'water heater', 'drain', 'pipefitter', 'repiping'] },
  '9014': { code: '9014', title: 'Janitorial Services by Contractors', rate: 3.8, family: 'service', keywords: ['janitor', 'janitorial', 'custodian', 'commercial cleaning', 'floor care', 'cleaning crew'] },
  '9015': { code: '9015', title: 'Building Operation by Contractors (Maintenance)', rate: 3.95, family: 'service', keywords: ['maintenance technician', 'building maintenance', 'handyman', 'hvac filter', 'property maintenance', 'make-ready'] },
  '9079': { code: '9079', title: 'Restaurant NOC', rate: 1.25, family: 'service', keywords: ['line cook', 'server', 'dishwasher', 'restaurant', 'prep cook', 'bartender'] },
  '8017': { code: '8017', title: 'Store: Retail NOC', rate: 1.1, family: 'service', keywords: ['retail associate', 'cashier', 'stock associate', 'store'] },
  '0042': { code: '0042', title: 'Landscape Gardening', rate: 4.6, family: 'contractor', keywords: ['landscaper', 'landscaping', 'lawn care', 'mowing', 'irrigation', 'sod', 'mulch'] },
  '0106': { code: '0106', title: 'Tree Pruning, Repairing or Trimming', rate: 9.4, family: 'contractor', keywords: ['tree trimming', 'tree removal', 'arborist', 'climber', 'stump grinding', 'bucket truck'] },
  '7219': { code: '7219', title: 'Trucking: Local and Long Distance Hauling', rate: 6.75, family: 'transport', keywords: ['cdl driver', 'truck driver', 'hauling', 'box truck', 'delivery driver', 'freight'] },
  '8380': { code: '8380', title: 'Automobile Service or Repair Center', rate: 2.85, family: 'service', keywords: ['auto technician', 'mechanic', 'brake', 'oil change', 'auto repair', 'diagnostics'] },
};

export function rateOf(code: string): number {
  const c = CLASSES[code];
  if (!c) throw new Error(`Unknown class code ${code}`);
  return c.rate;
}

export function isClericalOrSales(code: string): boolean {
  return code === '8810' || code === '8742';
}
