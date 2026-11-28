/**
 * Shapes of the records Tideline reads. Each mirrors what NeuralMetrics says its products
 * produce (from their public product pages), so Tideline can sit beside them:
 * - Submission       ~ an ACORD 130 workers' comp application plus GIA's decision and
 *                      Classification's codes (each with confidence and reasoning)
 * - Signal           ~ a Risk Intelligence / ARKUS insight (value, confidence, source link,
 *                      timestamp), but observed during the policy term, not only at submission
 * - AuditReport      ~ CHRIS's audit output (employer details, employee list, class codes,
 *                      wages, overtime, subcontractors, 941 cross-check, variance)
 */

export type StateCode = 'GA' | 'NC' | 'AZ' | 'TN' | 'FL';

export type Party = {
  name: string;
  dba?: string;
  fein?: string;
  street: string;
  city: string;
  state: StateCode;
  zip: string;
  phone?: string;
  website?: string;
};

export type RatingLine = { classCode: string; employees: number; payroll: number };

export type Submission = {
  id: string;
  receivedAt: string;
  broker: string;
  applicant: Party;
  yearsInBusiness: number;
  operations: string;
  rating: RatingLine[];
  officers: { name: string; included: boolean; payroll: number }[];
  usesSubcontractors: boolean;
  /** GIA-shaped decision. */
  gia: { decision: 'Eligible' | 'Refer' | 'Ineligible'; reasons: string[] };
  /** Classification-shaped output: the code it would assign from the business's footprint. */
  classification: { wcCode: string; confidence: number; reasoning: string };
};

export type Policy = {
  id: string;
  submissionId: string;
  insured: Party;
  broker: string;
  effective: string;
  expiry: string;
  emr: number;
  /** Pay-as-you-go: a payroll provider reports actual payroll every month. */
  paygo: boolean;
  estimated: RatingLine[];
  depositPremium: number;
};

export type SignalKind =
  | 'headcount'
  | 'job_posting'
  | 'website_change'
  | 'permit'
  | 'coi_on_file'
  | 'payroll_report'
  | 'endorsement';

export type Signal = {
  id: string;
  kind: SignalKind;
  observedAt: string;
  /** Source link, as a Risk Intelligence insight carries. */
  source: string;
  confidence: number;
  /** Who the record is about, as written in the source. Tideline must resolve it. */
  subject: Party;
  /** Free text (job post body, services page) for the classifier. */
  text?: string;
  value?: number;
  data?: Record<string, unknown>;
};

export type AuditEmployee = {
  name: string;
  classCode: string;
  duties: 'clerical' | 'outside_sales' | 'field' | 'mixed';
  officer: boolean;
  grossWages: number;
  overtimePay: number;
  overtimeMultiplier: number;
};

export type SubPayment = { name: string; amount: number; coiOnFile: boolean; workClass: string };

export type AuditReport = {
  id: string;
  completedAt: string;
  employer: Party;
  periodStart: string;
  periodEnd: string;
  employees: AuditEmployee[];
  subcontractors: SubPayment[];
  form941Wages: number;
};

export type Scenario =
  | 'stable'
  | 'disclosed_growth'
  | 'undisclosed_growth'
  | 'misclassified'
  | 'ops_drift'
  | 'uninsured_subs'
  | 'overtime_heavy'
  | 'shrinking';

/** Drivers Tideline can name for a variance. */
export type Driver =
  | 'under_declaration'
  | 'misclassification'
  | 'new_operations'
  | 'uninsured_subcontractors'
  | 'return_premium'
  | 'none';

/** One event in the log. Everything Tideline knows arrives as one of these. */
export type TidelineEvent =
  | { id: string; ts: string; type: 'submission'; payload: Submission }
  | { id: string; ts: string; type: 'policy_bound'; payload: Policy }
  | { id: string; ts: string; type: 'signal'; payload: Signal }
  | { id: string; ts: string; type: 'audit_completed'; payload: { policyId: string; report: AuditReport } };
