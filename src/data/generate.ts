/**
 * Synthetic workers' comp book: 48 fictional small businesses, each with a submission, a bound
 * policy, a year of in-term signals, and a CHRIS-style audit report. Every business, website
 * (*.example), permit portal and person here is invented.
 *
 * Planted scenarios (ground truth goes to truth.json, which the engine never reads):
 *   stable              declared ≈ actual
 *   disclosed_growth    grew mid-term AND told the carrier (endorsement)    -> no surprise at audit
 *   undisclosed_growth  grew mid-term, told no one                          -> additional premium
 *   misclassified       field workers declared as clerical/sales            -> additional premium
 *   ops_drift           started a riskier operation mid-term                -> additional premium
 *   uninsured_subs      paid subcontractors with no certificate on file     -> additional premium
 *   overtime_heavy      big gross wages from overtime (excluded at audit)   -> no surprise; a naive diff false-alarms
 *   shrinking           lost staff mid-term                                 -> return premium owed to the insured
 */
import { CLASSES } from '../domain/classes.ts';
import { rateAudit, rateLines } from '../domain/rules.ts';
import type { AuditEmployee, AuditReport, Party, Policy, RatingLine, Scenario, Signal, StateCode, SubPayment, Submission, TidelineEvent } from '../domain/types.ts';
import { addDays, addMonths } from '../lib/dates.ts';
import { rng, type Rng } from '../lib/rng.ts';

type Industry = {
  key: string;
  governing: string;
  office: string[];
  stems: string[];
  suffix: string[];
  ops: string;
  services: string[];
  fieldTitle: string;
  drift?: { classCode: string; service: string; title: string };
  /** Misclassification templates: what they claim vs what they do. */
  claimed?: { ops: string; classes: string[] };
};

const INDUSTRIES: Record<string, Industry> = {
  roofing: { key: 'roofing', governing: '5551', office: ['8810', '8742'], stems: ['Rivera', 'Summit Peak', 'Bluejay', 'Ironclad', 'Pinecrest', 'Halvorsen'], suffix: ['Roofing', 'Roofing & Gutters', 'Roof Co'], ops: 'Residential re-roofing and gutter installation', services: ['Roof replacement', 'Shingle repair', 'Gutter installation', 'Storm damage inspections'], fieldTitle: 'Roofer' },
  carpentry: { key: 'carpentry', governing: '5645', office: ['8810'], stems: ['Oakline', 'Hartwell', 'Cedar & Stone', 'Northpoint', 'Brightwater', 'Kinsale', 'Ashgrove'], suffix: ['Builders', 'Remodeling', 'Carpentry'], ops: 'Residential remodeling, framing and finish carpentry', services: ['Kitchen and bath remodels', 'Deck builds', 'Trim and finish carpentry', 'Framing'], fieldTitle: 'Carpenter', drift: { classCode: '5551', service: 'Roof replacement and reroofing', title: 'Roofer' } },
  electrical: { key: 'electrical', governing: '5190', office: ['8810', '8742'], stems: ['Voltline', 'Corbin', 'Amperage', 'Kessler', 'Lumen Bay'], suffix: ['Electric', 'Electrical Services'], ops: 'Residential and light commercial electrical wiring', services: ['Panel upgrades', 'EV charger installation', 'Rewiring', 'Lighting'], fieldTitle: 'Electrician' },
  plumbing: { key: 'plumbing', governing: '5183', office: ['8810'], stems: ['Clearflow', 'Dunmore', 'Bellamy', 'Copperhead', 'Riverside'], suffix: ['Plumbing', 'Plumbing & Drain'], ops: 'Residential plumbing service and repiping', services: ['Water heaters', 'Drain cleaning', 'Repiping', 'Leak repair'], fieldTitle: 'Plumber' },
  janitorial: { key: 'janitorial', governing: '9014', office: ['8810'], stems: ['Brightside', 'Pristine Path', 'Silverline', 'Magnolia'], suffix: ['Cleaning', 'Janitorial'], ops: 'Commercial office cleaning under annual contracts', services: ['Nightly office cleaning', 'Floor care', 'Restroom sanitation'], fieldTitle: 'Janitor' },
  landscaping: { key: 'landscaping', governing: '0042', office: ['8810'], stems: ['Greenleaf', 'Fairway', 'Willowbend', 'Mossrock', 'Thistle'], suffix: ['Landscaping', 'Lawn & Garden'], ops: 'Lawn maintenance, planting and irrigation', services: ['Weekly mowing', 'Mulch and planting', 'Irrigation repair'], fieldTitle: 'Landscaper', drift: { classCode: '0106', service: 'Tree trimming and tree removal', title: 'Tree climber' } },
  restaurant: { key: 'restaurant', governing: '9079', office: [], stems: ['Saffron Table', 'Little Fig', 'Harbor Grill', 'Juniper'], suffix: ['Kitchen', 'Bistro'], ops: 'Full-service restaurant, dine-in and takeout', services: ['Dine-in', 'Takeout', 'Private events'], fieldTitle: 'Line cook' },
  retail: { key: 'retail', governing: '8017', office: ['8810'], stems: ['Twin Pines', 'Copper Kettle', 'Wren & Willow', 'Marigold'], suffix: ['Hardware', 'Goods', 'Market'], ops: 'Neighbourhood retail store', services: ['In-store retail', 'Local delivery'], fieldTitle: 'Retail associate' },
  trucking: { key: 'trucking', governing: '7219', office: ['8810'], stems: ['Redline', 'Gateway', 'Longleaf', 'Bramble'], suffix: ['Logistics', 'Freight', 'Hauling'], ops: 'Local and regional box-truck hauling', services: ['Local freight', 'Regional hauling', 'Final-mile delivery'], fieldTitle: 'CDL driver' },
  auto: { key: 'auto', governing: '8380', office: ['8810'], stems: ['Precision', 'Torque Works', 'Eastside', 'Granite'], suffix: ['Auto Repair', 'Motors'], ops: 'General automobile repair and maintenance', services: ['Brakes', 'Diagnostics', 'Oil change', 'Suspension'], fieldTitle: 'Auto technician' },
  homeimprove: { key: 'homeimprove', governing: '5645', office: ['8810', '8742'], stems: ['HomeCraft', 'Peak Home', 'Evergreen Home', 'Keystone Home'], suffix: ['Solutions', 'Pros', 'Services'], ops: 'Cabinet and countertop installation for homeowners', services: ['Cabinet installation', 'Countertop installation', 'Kitchen refresh installs'], fieldTitle: 'Installer', claimed: { ops: 'Sales and project coordination for home improvement products; installation subcontracted', classes: ['8742', '8810'] } },
  propmaint: { key: 'propmaint', governing: '9015', office: ['8810'], stems: ['Lakeshore', 'Crestview', 'Union Square', 'Harbor Point'], suffix: ['Property Services', 'Property Partners'], ops: 'Building maintenance and make-ready crews for apartment owners', services: ['Make-ready turns', 'Building maintenance', 'Handyman repairs'], fieldTitle: 'Maintenance technician', claimed: { ops: 'Property management consulting and tenant administration', classes: ['8810'] } },
};

const BROKERS = ['Halyard Insurance Partners', 'Copperline Agency', 'Bramblewood Risk', 'Northgate & Sons', 'Meridian Ash Brokerage'];

const CITIES: Record<StateCode, { city: string; zip: string; area: string }[]> = {
  GA: [{ city: 'Atlanta', zip: '30318', area: '404' }, { city: 'Marietta', zip: '30060', area: '770' }, { city: 'Savannah', zip: '31401', area: '912' }],
  NC: [{ city: 'Charlotte', zip: '28203', area: '704' }, { city: 'Raleigh', zip: '27603', area: '919' }, { city: 'Durham', zip: '27701', area: '919' }],
  AZ: [{ city: 'Phoenix', zip: '85004', area: '602' }, { city: 'Mesa', zip: '85201', area: '480' }, { city: 'Tucson', zip: '85701', area: '520' }],
  TN: [{ city: 'Nashville', zip: '37203', area: '615' }, { city: 'Knoxville', zip: '37902', area: '865' }, { city: 'Chattanooga', zip: '37402', area: '423' }],
  FL: [{ city: 'Tampa', zip: '33602', area: '813' }, { city: 'Orlando', zip: '32801', area: '407' }, { city: 'Jacksonville', zip: '32202', area: '904' }],
};
const STREETS = ['Industrial Blvd', 'Peachtree St', 'Commerce Dr', 'Mill Creek Rd', 'Harbor Ave', 'Elm St', 'Old Dixie Hwy', 'Ridgeway Pkwy', 'Maple Ln', 'Foundry Way'];
const FIRST = ['James', 'Maria', 'Luis', 'Aisha', 'Tom', 'Priya', 'Andre', 'Keisha', 'Marco', 'Grace', 'Darnell', 'Elena', 'Victor', 'Hannah', 'Omar', 'Rosa', 'Caleb', 'Mei', 'Tyrone', 'Ana', 'Owen', 'Fatima', 'Jorge', 'Lena'];
const LAST = ['Rivera', 'Okafor', 'Nguyen', 'Patel', 'Brooks', 'Garcia', 'Hughes', 'Kim', 'Mendez', 'Sullivan', 'Ward', 'Ortiz', 'Coleman', 'Park', 'Reyes', 'Foster', 'Diaz', 'Bennett', 'Santos', 'Fischer'];
const SUB_NAMES = ['Apex Labor Partners', 'J&R Contractors', 'Southside Labor Co', 'Delgado Brothers', 'Quick Crew Services', 'TMZ Field Services', 'Blue Ridge Crew', 'Salazar Contracting', 'Metro Workforce'];

/** The book's composition: scenario, industry, broker hint, PAYGO. Fixed so the story is stable. */
const PLAN: { scenario: Scenario; industry: string; broker?: string; paygo?: boolean }[] = [
  { scenario: 'stable', industry: 'roofing' }, { scenario: 'stable', industry: 'electrical', paygo: true }, { scenario: 'stable', industry: 'plumbing' },
  { scenario: 'stable', industry: 'janitorial', paygo: true }, { scenario: 'stable', industry: 'restaurant', paygo: true }, { scenario: 'stable', industry: 'retail' },
  { scenario: 'stable', industry: 'trucking' }, { scenario: 'stable', industry: 'auto', paygo: true }, { scenario: 'stable', industry: 'landscaping' },
  { scenario: 'stable', industry: 'carpentry', broker: 'Copperline Agency' }, { scenario: 'stable', industry: 'electrical' }, { scenario: 'stable', industry: 'restaurant' },
  { scenario: 'stable', industry: 'retail', paygo: true },
  { scenario: 'disclosed_growth', industry: 'roofing' }, { scenario: 'disclosed_growth', industry: 'plumbing', paygo: true }, { scenario: 'disclosed_growth', industry: 'janitorial' },
  { scenario: 'disclosed_growth', industry: 'trucking' }, { scenario: 'disclosed_growth', industry: 'electrical' },
  { scenario: 'undisclosed_growth', industry: 'roofing', broker: 'Copperline Agency' }, { scenario: 'undisclosed_growth', industry: 'carpentry', broker: 'Copperline Agency' },
  { scenario: 'undisclosed_growth', industry: 'roofing', broker: 'Copperline Agency' }, { scenario: 'undisclosed_growth', industry: 'electrical' },
  { scenario: 'undisclosed_growth', industry: 'landscaping' }, { scenario: 'undisclosed_growth', industry: 'carpentry', broker: 'Copperline Agency' },
  { scenario: 'undisclosed_growth', industry: 'plumbing', broker: 'Copperline Agency' },
  { scenario: 'misclassified', industry: 'homeimprove', broker: 'Copperline Agency' }, { scenario: 'misclassified', industry: 'homeimprove' }, { scenario: 'misclassified', industry: 'propmaint' },
  { scenario: 'misclassified', industry: 'propmaint', paygo: true }, { scenario: 'misclassified', industry: 'homeimprove' }, { scenario: 'misclassified', industry: 'propmaint' },
  { scenario: 'ops_drift', industry: 'carpentry' }, { scenario: 'ops_drift', industry: 'carpentry' }, { scenario: 'ops_drift', industry: 'landscaping', paygo: true },
  { scenario: 'ops_drift', industry: 'landscaping' }, { scenario: 'ops_drift', industry: 'carpentry' },
  { scenario: 'uninsured_subs', industry: 'roofing' }, { scenario: 'uninsured_subs', industry: 'carpentry' }, { scenario: 'uninsured_subs', industry: 'plumbing' },
  { scenario: 'uninsured_subs', industry: 'electrical' },
  { scenario: 'overtime_heavy', industry: 'trucking', paygo: true }, { scenario: 'overtime_heavy', industry: 'janitorial', paygo: true }, { scenario: 'overtime_heavy', industry: 'auto', paygo: true },
  { scenario: 'overtime_heavy', industry: 'restaurant', paygo: true },
  { scenario: 'shrinking', industry: 'retail' }, { scenario: 'shrinking', industry: 'trucking', paygo: true }, { scenario: 'shrinking', industry: 'landscaping' },
  { scenario: 'shrinking', industry: 'restaurant' },
];

type Person = { name: string; classCode: string; duties: AuditEmployee['duties']; officer: boolean; wage: number; from: number; to: number; otShare: number };

export type Truth = {
  policies: Record<string, { scenario: Scenario; changeMonth: number | null; newClass: string | null; auditPremium: number; depositPremium: number; expectedDriver: string }>;
  signals: Record<string, string | null>;
  /** The class of work a text signal describes (job posts, permits, services pages). */
  signalClass: Record<string, string>;
};

export type Book = { events: TidelineEvent[]; truth: Truth; asOfMonths: string[] };

const EXPECTED_DRIVER: Record<Scenario, string> = {
  stable: 'none', disclosed_growth: 'none', overtime_heavy: 'none',
  undisclosed_growth: 'under_declaration', misclassified: 'misclassification', ops_drift: 'new_operations',
  uninsured_subs: 'uninsured_subcontractors', shrinking: 'return_premium',
};

export function generateBook(seed = 20251): Book {
  const r = rng(seed);
  const events: TidelineEvent[] = [];
  const truth: Truth = { policies: {}, signals: {}, signalClass: {} };
  let sigN = 0;
  const usedNames = new Set<string>();
  const states: StateCode[] = ['GA', 'NC', 'AZ', 'TN', 'FL'];

  const pushSignal = (s: Omit<Signal, 'id'>, policyId: string | null, workClass?: string) => {
    const id = `sig_${String(++sigN).padStart(4, '0')}`;
    const signal: Signal = { id, ...s };
    truth.signals[id] = policyId;
    if (workClass) truth.signalClass[id] = workClass;
    events.push({ id: `evt_${id}`, ts: s.observedAt, type: 'signal', payload: signal });
  };

  PLAN.forEach((plan, i) => {
    const ind = INDUSTRIES[plan.industry]!;
    const scenario = plan.scenario;
    const policyId = `POL-${String(1001 + i)}`;
    const state = states[i % states.length]!;
    const loc = r.pick(CITIES[state]);
    let legalName = '';
    for (let tries = 0; tries < 20 && (!legalName || usedNames.has(legalName)); tries++) legalName = `${r.pick(ind.stems)} ${r.pick(ind.suffix)}`;
    usedNames.add(legalName);
    const suffix = r.pick(['LLC', 'Inc.', 'LLC', 'Co.']);
    const legal = `${legalName} ${legalName.endsWith(' Co') && suffix === 'Co.' ? 'LLC' : suffix}`; // never "Roof Co Co."
    const slug = legalName.toLowerCase().replace(/&/g, 'and').replace(/[^a-z0-9]+/g, '');
    const insured: Party = {
      name: legal,
      ...(r.chance(0.25) ? { dba: legalName } : {}),
      fein: `${r.int(20, 98)}-${r.int(1000000, 9999999)}`,
      street: `${r.int(100, 9800)} ${r.pick(STREETS)}`,
      city: loc.city,
      state,
      zip: loc.zip,
      phone: `(${loc.area}) ${r.int(200, 989)}-${String(r.int(0, 9999)).padStart(4, '0')}`,
      website: `https://www.${slug}.example`,
    };
    const broker = plan.broker ?? r.pick(BROKERS.filter((b) => b !== 'Copperline Agency'));
    const effective = `2025-${String(1 + (i % 6)).padStart(2, '0')}-01`;
    const expiry = addMonths(effective, 12);
    const emr = Math.round(r.between(0.82, 1.18) * 100) / 100;
    const paygo = plan.paygo ?? false;

    // --- the true workforce over the 12-month term ---
    const people: Person[] = [];
    const person = (classCode: string, duties: Person['duties'], wage: number, from = 0, to = 12, officer = false): Person => {
      const p: Person = { name: `${r.pick(FIRST)} ${r.pick(LAST)}`, classCode, duties, officer, wage, from, to, otShare: duties === 'field' ? r.between(0, 0.05) : 0 };
      people.push(p);
      return p;
    };
    const fieldWage = () => r.between(42_000, 62_000);
    const nField = r.int(4, 14);
    for (let k = 0; k < nField; k++) person(ind.governing, 'field', fieldWage());
    if (ind.office.includes('8810')) for (let k = 0, n = r.int(1, 3); k < n; k++) person('8810', scenario === 'misclassified' && r.chance(0.5) ? 'mixed' : 'clerical', r.between(38_000, 50_000));
    if (ind.office.includes('8742')) for (let k = 0, n = r.int(1, 2); k < n; k++) person('8742', 'outside_sales', r.between(55_000, 75_000));
    const officerClass = ind.office.includes('8810') ? '8810' : ind.governing;
    person(officerClass, officerClass === '8810' ? 'clerical' : 'field', r.chance(0.35) ? r.between(160_000, 230_000) : r.between(85_000, 125_000), 0, 12, true);

    const changeMonth = ['stable', 'misclassified', 'uninsured_subs', 'overtime_heavy'].includes(scenario) ? null : r.int(3, 7);
    let newClass: string | null = null;
    const declaredAdjust: Record<string, number> = {};

    if (scenario === 'disclosed_growth' || scenario === 'undisclosed_growth') {
      const hires = Math.max(2, Math.round(nField * r.between(0.4, 0.75)));
      for (let k = 0; k < hires; k++) person(ind.governing, 'field', fieldWage(), changeMonth!, 12);
    }
    if (scenario === 'shrinking') {
      const field = people.filter((p) => p.classCode === ind.governing && !p.officer);
      const cut = Math.max(2, Math.round(field.length * r.between(0.3, 0.45)));
      for (const p of field.slice(0, cut)) p.to = changeMonth!;
    }
    if (scenario === 'ops_drift' && ind.drift) {
      newClass = ind.drift.classCode;
      for (let k = 0, n = r.int(3, 5); k < n; k++) person(newClass, 'field', r.between(46_000, 64_000), changeMonth!, 12);
    }
    if (scenario === 'overtime_heavy') for (const p of people) if (p.duties === 'field') p.otShare = r.between(0.16, 0.26);
    if (scenario === 'misclassified') {
      // Most of the "office/sales" headcount on the application actually works in the field.
      for (const p of people) if (p.classCode === ind.governing && !p.officer && r.chance(0.85)) declaredAdjust[p.name] = 1;
    }

    // --- submission and policy (what the business declared) ---
    const declaredByClass = new Map<string, { employees: number; payroll: number }>();
    const declare = (code: string, pay: number) => {
      const d = declaredByClass.get(code) ?? { employees: 0, payroll: 0 };
      d.employees += 1;
      d.payroll += pay;
      declaredByClass.set(code, d);
    };
    const claimed = scenario === 'misclassified' ? ind.claimed : undefined;
    for (const p of people) {
      if (p.from > 0) continue; // hired after binding: not on the application
      let code = p.classCode;
      if (claimed && declaredAdjust[p.name]) code = r.chance(0.6) ? claimed.classes[0]! : claimed.classes[claimed.classes.length - 1]!;
      // An honest estimate includes the straight-time part of expected overtime hours (it is payroll).
      const pay = p.officer ? p.wage : p.wage * (1 + p.otShare) * r.between(0.97, 1.03);
      declare(code, pay);
    }
    const estimated: RatingLine[] = [...declaredByClass].map(([classCode, d]) => ({ classCode, employees: d.employees, payroll: Math.round(d.payroll / 100) * 100 }));
    const depositPremium = rateLines(estimated, emr).premium;
    const receivedAt = addDays(effective, -r.int(20, 40));
    const submissionId = `SUB-${String(5001 + i)}`;
    const trueGoverning = ind.governing;
    const misCode = claimed?.classes[0];
    const submission: Submission = {
      id: submissionId,
      receivedAt,
      broker,
      applicant: insured,
      yearsInBusiness: r.int(2, 24),
      operations: claimed ? claimed.ops : ind.ops,
      rating: estimated,
      officers: people.filter((p) => p.officer).map((p) => ({ name: p.name, included: true, payroll: Math.round(p.wage) })),
      usesSubcontractors: scenario === 'uninsured_subs' ? r.chance(0.5) : ind.governing === '5551' || ind.governing === '5645',
      gia: {
        decision: CLASSES[trueGoverning]!.rate > 10 || claimed ? 'Refer' : 'Eligible',
        reasons: [
          `WC ${estimated.map((l) => l.classCode).join(', ')}: payroll in band`,
          ...(CLASSES[trueGoverning]!.rate > 10 && !claimed ? ['Roofing exposure: underwriter referral'] : []),
          ...(claimed ? [`Declared operations "${claimed.ops.toLowerCase()}" vs Classification ${trueGoverning}: refer`] : []),
        ],
      },
      classification: claimed
        ? { wcCode: trueGoverning, confidence: round2(r.between(0.84, 0.93)), reasoning: `Website lists ${ind.services[0]!.toLowerCase()}; job posts are for ${ind.fieldTitle.toLowerCase()}s, not ${misCode === '8742' ? 'outside sales' : 'office staff'}.` }
        : plan.industry === 'retail' && r.chance(0.5)
          ? { wcCode: '8810', confidence: round2(r.between(0.6, 0.7)), reasoning: 'Website is mostly an online catalogue; low-confidence office reading.' }
          : { wcCode: trueGoverning, confidence: round2(r.between(0.9, 0.97)), reasoning: `Operations and website consistent with ${CLASSES[trueGoverning]!.title}.` },
    };
    const policy: Policy = { id: policyId, submissionId, insured, broker, effective, expiry, emr, paygo, estimated, depositPremium };
    events.push({ id: `evt_sub_${submissionId}`, ts: receivedAt, type: 'submission', payload: submission });
    events.push({ id: `evt_pol_${policyId}`, ts: effective, type: 'policy_bound', payload: policy });

    // --- signals during the term ---
    const at = (month: number, dayJitter = 20) => addDays(addMonths(effective, month), r.int(0, dayJitter));
    const variant = () => nameVariant(r, insured);
    const active = (m: number, filter?: (p: Person) => boolean) => people.filter((p) => p.from <= m && p.to > m && (!filter || filter(p))).length;
    const domain = insured.website!.replace('https://www.', '');

    // Team-page headcount, roughly quarterly.
    for (const m of [1, 4, 7, 10]) {
      const n = active(m);
      pushSignal({ kind: 'headcount', observedAt: at(m), source: `https://${domain}/about/team`, confidence: round2(r.between(0.6, 0.8)), subject: { ...variant(), website: insured.website }, value: Math.max(1, Math.round(n * r.between(0.9, 1.1))) }, policyId);
    }
    // Services page at binding, and again when it changes.
    pushSignal({ kind: 'website_change', observedAt: at(0, 5), source: `https://${domain}/services`, confidence: 0.9, subject: { ...variant(), website: insured.website }, text: `Our services: ${ind.services.join('; ')}.` }, policyId, ind.governing);
    if (scenario === 'ops_drift' && ind.drift) {
      pushSignal({ kind: 'website_change', observedAt: at(changeMonth!, 10), source: `https://${domain}/services`, confidence: 0.9, subject: { ...variant(), website: insured.website }, text: `Our services: ${[...ind.services, ind.drift.service].join('; ')}. New: ${ind.drift.service.toLowerCase()} crews now available.` }, policyId, ind.drift.classCode);
      for (let k = 0, n = r.int(1, 2); k < n; k++) pushSignal(jobPost(r, variant(), insured, ind.drift.title, ind.drift.classCode, at(changeMonth! + k, 25)), policyId, ind.drift.classCode);
      for (let k = 0, n = r.int(1, 3); k < n; k++) pushSignal(permit(r, variant(), insured, ind.drift.classCode, at(changeMonth! + 1 + k, 25), []), policyId, ind.drift.classCode);
    }
    // Job posts: growth and misclassification show field hiring; everyone posts the odd office role.
    if (scenario === 'undisclosed_growth' || scenario === 'disclosed_growth') {
      for (let k = 0, n = r.int(2, 3); k < n; k++) pushSignal(jobPost(r, variant(), insured, ind.fieldTitle, ind.governing, at(changeMonth! - 1 + k, 25)), policyId, ind.governing);
    }
    if (scenario === 'misclassified') {
      for (let k = 0, n = r.int(1, 2); k < n; k++) pushSignal(jobPost(r, variant(), insured, ind.fieldTitle, ind.governing, at(r.int(1, 8), 25)), policyId, ind.governing);
    }
    if (r.chance(0.35)) pushSignal(jobPost(r, variant(), insured, r.pick(['Office manager', 'Bookkeeper', 'Scheduling coordinator']), '8810', at(r.int(1, 10), 25)), policyId, '8810');

    // Subcontractors: permits name them; certificates arrive only for the insured ones.
    const subs: SubPayment[] = [];
    if (scenario === 'uninsured_subs' || ((ind.governing === '5551' || ind.governing === '5645') && r.chance(0.5))) {
      const uninsured = scenario === 'uninsured_subs';
      for (let k = 0, n = uninsured ? r.int(2, 3) : r.int(1, 2); k < n; k++) {
        const subName = r.pick(SUB_NAMES.filter((s) => !subs.some((x) => x.name === s)));
        const amount = Math.round(r.between(uninsured ? 30_000 : 15_000, uninsured ? 75_000 : 35_000) / 100) * 100;
        subs.push({ name: subName, amount, coiOnFile: !uninsured, workClass: ind.governing });
        const month = r.int(1, 9);
        pushSignal(permit(r, variant(), insured, ind.governing, at(month, 25), [subName], amount / r.between(0.3, 0.4)), policyId, ind.governing);
        if (!uninsured) pushSignal({ kind: 'coi_on_file', observedAt: at(month, 10), source: `carrier://policy-admin/coi/${policyId}-${k + 1}`, confidence: 1, subject: { ...insured }, data: { subcontractor: subName, carrier: 'Valid WC certificate' } }, policyId);
      }
    }
    if (scenario !== 'uninsured_subs' && ['5551', '5645', '5190', '5183'].includes(ind.governing) && r.chance(0.6)) {
      pushSignal(permit(r, variant(), insured, ind.governing, at(r.int(1, 10), 25), []), policyId, ind.governing);
    }

    // Endorsement: disclosed growth tells the carrier.
    if (scenario === 'disclosed_growth') {
      const after = people.filter((p) => !p.officer);
      const est = new Map<string, number>();
      for (const p of after) est.set(p.classCode, (est.get(p.classCode) ?? 0) + p.wage * ((p.to - p.from) / 12));
      for (const p of people.filter((x) => x.officer)) est.set(p.classCode, (est.get(p.classCode) ?? 0) + p.wage);
      const lines = [...est].map(([classCode, payroll]) => ({ classCode, employees: people.filter((p) => p.classCode === classCode).length, payroll: Math.round(payroll / 100) * 100 }));
      pushSignal({ kind: 'endorsement', observedAt: at(changeMonth!, 15), source: `carrier://policy-admin/endorsement/${policyId}-1`, confidence: 1, subject: { ...insured }, data: { reason: 'Insured reported added crew; estimated payroll revised', estimated: lines } }, policyId);
    }

    // Pay-as-you-go reports: what the payroll provider sends, using the employer's own class codes.
    if (paygo) {
      for (let m = 0; m < 12; m++) {
        const byClass: Record<string, { gross: number; overtime: number }> = {};
        for (const p of people) {
          if (p.from > m || p.to <= m) continue;
          let code = p.classCode;
          if (claimed && declaredAdjust[p.name]) code = claimed.classes[0]!;
          const base = p.wage / 12;
          const ot = base * p.otShare * 1.5;
          const row = (byClass[code] ??= { gross: 0, overtime: 0 });
          row.gross += base + ot;
          row.overtime += ot;
        }
        for (const v of Object.values(byClass)) { v.gross = Math.round(v.gross); v.overtime = Math.round(v.overtime); }
        pushSignal({ kind: 'payroll_report', observedAt: addDays(addMonths(effective, m + 1), 3), source: `paygo://payroll-provider/${policyId}/${addMonths(effective, m).slice(0, 7)}`, confidence: 1, subject: { name: insured.name, fein: insured.fein!, street: insured.street, city: insured.city, state: insured.state, zip: insured.zip }, data: { month: addMonths(effective, m).slice(0, 7), byClass, overtimeMultiplier: 1.5 } }, policyId);
      }
    }

    // Look-alike businesses: same trade, similar name, elsewhere. Tideline must NOT attach these.
    for (let k = 0, n = r.int(0, 2); k < n; k++) {
      // A third are local competitors in the same city: only phone, street or website can tell them apart.
      const local = r.chance(0.35);
      const otherState = local || r.chance(0.5) ? state : r.pick(states.filter((s) => s !== state));
      const otherLoc = local ? loc : r.pick(CITIES[otherState].filter((c) => c.city !== insured.city));
      const stem = legalName.split(' ')[0]!;
      const decoy: Party = { name: `${stem} ${r.pick(ind.suffix)} ${r.pick(['LLC', 'Inc.', 'Group'])}`, street: `${r.int(100, 9800)} ${r.pick(STREETS)}`, city: otherLoc.city, state: otherState, zip: otherLoc.zip, ...(r.chance(0.5) ? { phone: `(${otherLoc.area}) ${r.int(200, 989)}-${String(r.int(0, 9999)).padStart(4, '0')}` } : {}) };
      const m = r.int(1, 10);
      const hazardous = ind.drift?.classCode ?? ind.governing;
      const permitted = ['5551', '5645', '5190', '5183', '0106', '0042'].includes(hazardous);
      const kind = permitted ? r.pick(['job_posting', 'permit', 'job_posting'] as const) : 'job_posting';
      pushSignal(kind === 'permit' ? permit(r, decoy, decoy, hazardous, at(m, 25), []) : jobPost(r, decoy, decoy, ind.drift?.title ?? ind.fieldTitle, hazardous, at(m, 25)), null, hazardous);
    }

    // --- the audit (what CHRIS would extract after expiry) ---
    const employees: AuditEmployee[] = people.map((p) => {
      const months = Math.max(0, Math.min(12, p.to) - p.from);
      const base = p.wage * (months / 12);
      const overtimePay = Math.round(base * p.otShare * 1.5);
      const duties = claimed && declaredAdjust[p.name] ? 'field' : p.duties;
      return { name: p.name, classCode: p.classCode, duties, officer: p.officer, grossWages: Math.round(base + overtimePay), overtimePay, overtimeMultiplier: 1.5 };
    }).filter((e) => e.grossWages > 0);
    const report: AuditReport = {
      id: `AUD-${String(7001 + i)}`,
      completedAt: addDays(expiry, r.int(50, 80)),
      employer: { ...insured, name: r.chance(0.5) ? insured.name.toUpperCase() : insured.name },
      periodStart: effective,
      periodEnd: expiry,
      employees,
      subcontractors: subs,
      form941Wages: Math.round(employees.reduce((s, e) => s + e.grossWages, 0) * r.between(0.995, 1.005)),
    };
    events.push({ id: `evt_aud_${report.id}`, ts: report.completedAt, type: 'audit_completed', payload: { policyId, report } });

    // Deposit premium for disclosed growth moves with the endorsement; compare against that.
    truth.policies[policyId] = { scenario, changeMonth, newClass, auditPremium: rateAudit(report, emr).premium, depositPremium, expectedDriver: EXPECTED_DRIVER[scenario] };
  });

  events.sort((a, b) => (a.ts === b.ts ? a.id.localeCompare(b.id) : a.ts.localeCompare(b.ts)));
  const first = events[0]!.ts.slice(0, 7);
  const last = events[events.length - 1]!.ts;
  const asOfMonths: string[] = [];
  for (let m = `${first}-01`; m <= addMonths(last.slice(0, 7) + '-01', 1); m = addMonths(m, 1)) asOfMonths.push(m);
  return { events, truth, asOfMonths };
}

function round2(n: number): number {
  return Math.round(n * 100) / 100;
}

/** How the same business appears in someone else's record. */
function nameVariant(r: Rng, p: Party): Party {
  const roll = r.next();
  let name = p.name;
  if (roll < 0.2) name = p.name.toUpperCase().replace(/[.,]/g, '');
  else if (roll < 0.4) name = p.name.replace(/\s+(LLC|Inc\.|Co\.)$/, '');
  else if (roll < 0.55 && p.dba) name = p.dba;
  else if (roll < 0.7) name = p.name.replace(/&/g, 'and').replace(/\band\b/g, '&');
  else if (roll < 0.8) {
    const i = r.int(2, Math.max(2, name.length - 3));
    name = name.slice(0, i) + name.slice(i + 1); // a typo: one dropped letter
  }
  const v: Party = { name, street: p.street, city: p.city, state: p.state, zip: p.zip };
  if (r.chance(0.5)) v.phone = p.phone!;
  if (r.chance(0.3)) v.street = p.street.replace(/\bSt\b/, 'Street').replace(/\bDr\b/, 'Drive').replace(/\bBlvd\b/, 'Boulevard');
  if (r.chance(0.35)) v.street = ''; // job boards often show only city and state
  return v;
}

const JOB_LINES: Record<string, string[]> = {
  '5551': ['Must be comfortable working on steep pitch roofs and tear-offs.', 'Shingle and reroof experience required; harness provided.', 'You will spend the day up top in summer heat; fall-protection training on day one.', 'Hauling bundles up ladders and stripping old layers down to the deck.'],
  '5645': ['Framing, trim carpentry and cabinet install experience a plus.', 'Join our installation crew on residential remodels.', 'Bring your own nail gun and saw; we build out kitchens and hang doors in occupied homes.', 'Hanging uppers, scribing panels and setting countertops on site.'],
  '5190': ['Journeyman electrician license required; panel upgrades and rewiring.', 'EV charger install experience preferred.', 'Pull wire, set boxes and terminate breakers in new and older homes.'],
  '5183': ['Licensed plumber for water heater installs, drain and repiping calls.', 'Service plumbing in occupied homes.', 'Sweat copper, run PEX and clear clogged lines on service calls.'],
  '9014': ['Night-shift commercial cleaning crew; floor care experience a plus.', 'Janitorial routes across office parks.'],
  '9015': ['Make-ready turns, building maintenance and handyman repairs across our apartment portfolio.', 'Maintenance technician with HVAC filter and appliance experience.', 'Patch drywall, swap disposals and repaint units between tenants across 400 doors.'],
  '0042': ['Mowing, mulch and irrigation crews; valid license required.', 'Landscaping crew member for commercial lawn care.'],
  '0106': ['Climbing arborist for tree trimming and removals; bucket truck experience preferred.', 'Tree removal crew; stump grinding and rigging.', 'Spur work and limb lowering near power lines; chainsaw certification required.'],
  '9079': ['Line cook for a busy dinner service.', 'Prep cook and dishwasher roles open.'],
  '8017': ['Retail associate: cashier and stocking.', 'Store associate for weekend shifts.'],
  '7219': ['CDL driver for local box-truck hauling routes.', 'Delivery driver, final-mile freight.'],
  '8380': ['Auto technician for brakes, diagnostics and suspension.', 'Mechanic with ASE certification.'],
  '8810': ['Office manager to run billing, scheduling and data entry.', 'Bookkeeper for invoicing and payroll paperwork.'],
};

function jobPost(r: Rng, subject: Party, real: Party, jobTitle: string, classCode: string, observedAt: string): Omit<Signal, 'id'> {
  let title = jobTitle;
  const n = r.int(1, 4);
  const line = r.pick(JOB_LINES[classCode] ?? ['General help wanted.']);
  // Many field posts use a generic title and leave the trade to the description.
  if (classCode !== '8810' && r.chance(0.4)) title = r.pick(['General laborer', 'Crew member', 'Field technician', 'Helper']);
  return {
    kind: 'job_posting',
    observedAt,
    source: `https://jobs.example/posting/${r.int(100000, 999999)}`,
    confidence: 0.9,
    subject: { ...subject, city: real.city, state: real.state },
    text: `${subject.name} is hiring ${n > 1 ? `${n} ` : 'a '}${title}${n > 1 ? 's' : ''} in ${real.city}, ${real.state}. ${line} Full time, starts immediately.`,
  };
}

function permit(r: Rng, subject: Party, real: Party, classCode: string, observedAt: string, subcontractors: string[], value?: number): Omit<Signal, 'id'> {
  const work: Record<string, string> = { '5551': 'Residential reroof, full tear-off', '5645': 'Interior remodel, framing and finish carpentry', '5190': 'Electrical service upgrade', '5183': 'Repipe and water heater replacement', '0106': 'Tree removal in right-of-way', '0042': 'Landscape and irrigation install' };
  const v = Math.round((value ?? r.between(9_000, 45_000)) / 100) * 100;
  return {
    kind: 'permit',
    observedAt,
    source: `https://permits.${real.city.toLowerCase()}.example/record/${r.int(10000, 99999)}`,
    confidence: 0.95,
    subject,
    text: `${work[classCode] ?? 'Building work'} at ${r.int(100, 9900)} ${r.pick(STREETS)}, ${real.city}. Contractor: ${subject.name}.${subcontractors.length ? ` Subcontractors listed: ${subcontractors.join(', ')}.` : ''}`,
    value: v,
    data: { workClassHint: work[classCode] ?? 'Building work', subcontractors },
  };
}
