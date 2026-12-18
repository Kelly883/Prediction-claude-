/**
 * Fallback legal content shown when the CMS has no published sections, so
 * legal pages are never empty placeholders while the service takes payments.
 * CMS content, when published, takes precedence. Owner should have this
 * reviewed by qualified counsel for each jurisdiction served.
 */
export interface LegalSection { heading: string; body: string }

export const TERMS_FALLBACK: LegalSection[] = [
  { heading: '1. The service', body: 'PredictPro provides football prediction analysis and related content by subscription. Predictions are opinions based on data and analysis; they are not guarantees of any outcome, and no prediction should be treated as financial advice.' },
  { heading: '2. Eligibility (18+)', body: 'You must be at least 18 years old, or the legal gambling age in your jurisdiction if higher, to use PredictPro. You are responsible for ensuring that using this service and any betting activity you undertake is lawful where you live.' },
  { heading: '3. Subscriptions and auto-renewal', body: 'Paid plans give access for the period stated at purchase. Auto-renewal is off unless you explicitly opt in at checkout; if you opt in, your saved payment method will be charged at the then-current plan price at each renewal until you cancel. You can cancel auto-renewal at any time from your dashboard, and access continues until the end of the paid period.' },
  { heading: '4. Responsible gambling', body: 'Betting involves risk and you may lose money. Never bet more than you can afford to lose, never chase losses, and seek help from a recognised responsible-gambling organisation if betting stops being enjoyable.' },
  { heading: '5. Acceptable use', body: 'Accounts are personal. You may not share, resell or redistribute subscriber content, attempt to access other users\u2019 accounts or data, or interfere with the service\u2019s security or availability.' },
  { heading: '6. Availability and changes', body: 'We aim to publish predictions before each matchday but do not guarantee uninterrupted availability or that every fixture will be covered. We may update these terms; material changes will be notified in the service or by email.' },
  { heading: '7. Liability', body: 'To the extent permitted by law, PredictPro is not liable for betting losses or for decisions you make based on predictions. Nothing in these terms limits liability that cannot be limited by law.' },
];

export const PRIVACY_FALLBACK: LegalSection[] = [
  { heading: 'What we collect', body: 'Account details (name, email, phone, country), subscription and transaction records, security logs, and the minimum technical data needed to operate and secure the service. Card details are processed by our payment providers (Paystack and Flutterwave) and are not stored by PredictPro; reusable payment tokens are stored encrypted only with your auto-renew consent.' },
  { heading: 'How we use it', body: 'To provide your subscription, process payments and renewals, send service emails (verification, receipts, renewal notices), prevent fraud and abuse, and meet legal obligations. We do not sell personal data.' },
  { heading: 'Sharing', body: 'We share data only with processors needed to run the service (payment providers, email delivery, hosting, storage, analytics/security tooling) under appropriate safeguards, or where required by law.' },
  { heading: 'Retention and your rights', body: 'We keep account and transaction records for as long as needed for the service and legal/accounting requirements. You may request access, correction or deletion of your personal data, subject to those legal requirements, by contacting support.' },
  { heading: 'Security', body: 'We use encrypted connections, hashed passwords, two-factor authentication options, access controls and audit logging. No system is perfectly secure; please use a strong unique password and enable two-factor authentication.' },
];

export const REFUND_POLICY: LegalSection[] = [
  { heading: 'Subscriptions', body: 'Subscription fees pay for access to prediction content for the purchased period. Because content is delivered digitally and immediately, fees are generally non-refundable once access has been provided, except where required by law or where we have made an error (for example, a duplicate charge).' },
  { heading: 'Duplicate or erroneous charges', body: 'If you are charged twice for the same period, charged after cancelling auto-renewal, or charged an incorrect amount, contact support with your payment reference and we will investigate and refund erroneous charges to the original payment method.' },
  { heading: 'Auto-renewal', body: 'Auto-renewal only applies if you opted in at checkout. You can cancel at any time from your dashboard; cancellation stops future renewals and access continues until the end of the current paid period. Renewal charges already processed are handled under the duplicate/erroneous charge rule above if you cancelled before the renewal was taken.' },
  { heading: 'Provider refunds and chargebacks', body: 'Where a payment is refunded, reversed or disputed through Paystack or Flutterwave, the associated subscription access may be ended. Please contact us first so we can resolve billing problems quickly.' },
  { heading: 'How to request a refund', body: 'Email support with your account email, payment reference and reason. We aim to respond within a few business days. Approved refunds are returned via the original payment provider, whose processing times apply.' },
];
