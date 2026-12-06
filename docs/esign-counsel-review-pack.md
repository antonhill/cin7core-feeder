# Counsel review pack: electronic signing of quotations (Cin7 Core Toolbox)

Prepared for Michalsons on behalf of Spark Consulting. Draft v2 of 2026-12-06 (adds topic H, South African hosting and a possible second provider); **not yet sent**. This is a briefing, not a legal
position: where we have researched a point we say so and mark what we could not confirm. Nothing has been bought, signed or
accepted, and the feature is switched off in production.

## 1. What we are asking for
Written advice (or a marked-up position) on the seven topics below, in this priority order. Items marked **[gate]** must be settled
before the first live signing; the rest before any customer is enabled.

| # | Topic | Needed |
|---|---|---|
| A | POPIA roles, lawful basis, notices, security, operators | [gate] |
| B | DocuSeal's EU Data Processing Agreement and Terms of Service | [gate] (creating the account accepts both) |
| C | Cross-border transfer (POPIA s72) | [gate] |
| D | Validity of the electronic signature (ECTA) | before customers |
| E | Seven-year retention | [gate] (it sets the backup lock period, which cannot be shortened once written in compliance mode) |
| F | Deletion and erasure, including DocuSeal's copy and locked backups | before customers |
| G | Breach obligations and notification chain | before customers |
| H | South African hosting and a possible second provider | before customers (not a gate for the first test) |

We would also value a template operator agreement, signer notice text and privacy-notice wording (section 8).

## 2. The service in brief
Spark runs **Cin7 Core Toolbox**, a web application used by businesses (our customers) that run Cin7 Core inventory software. A new
module lets an owner or admin of a customer organisation send a **sales quotation** to one of the customer's own buyers for
electronic signature.

**Flow:**
1. The customer's admin picks a Cin7 quotation in Toolbox. Toolbox reads the quotation and its PDF from Cin7, checks the printed PDF matches the quotation data, and stores a hash.
2. Toolbox creates a signing request at **DocuSeal** (a third-party e-signature provider; the EU cloud, `docuseal.eu`, hosted on AWS Ireland), with **email one-time-code verification** required for the signer (six digits, single use, valid ten minutes).
3. Toolbox emails the signer a link (sent by Toolbox through its own transactional email provider, not by DocuSeal). The signer opens a small separate web app on its own domain that embeds DocuSeal's signing form, receives the code by email, reviews and signs.
4. DocuSeal reports completion. Toolbox downloads the **signed PDF and the audit-log PDF**, verifies hashes, and stores them in a private storage bucket (Supabase, Ireland). An hourly job copies them to a **separate, write-once (Object Lock) backup bucket** in AWS eu-west-1.
5. The customer's admin sees the status and downloads evidence. Spark staff can see operational status, not documents, unless support access is granted.

**Roles as we understand them (please confirm):** the customer organisation is the **responsible party** for its buyers' personal
information; **Spark is an operator** (POPIA s20-21); **DocuSeal LLC** (Chicago, USA, operating the EU cloud) is a **sub-operator**;
Toolbox's email, hosting and database providers are further sub-operators. Spark is the responsible party only for its own
account and billing data.

## 3. Personal information involved
| Data | Where |
|---|---|
| Signer name and email address (taken from the Cin7 contact on the quotation) | Toolbox database; DocuSeal EU; email provider; Cin7 (already held) |
| IP address and browser details of the signer at signing (captured by DocuSeal; the signing app also passes the IP to Toolbox for rate limiting) | DocuSeal audit log (inside the audit PDF); Toolbox logs (allow-listed fields) |
| Event timestamps, the one-time-code event | Audit log PDF; Toolbox event table |
| Signature image or typed name, the signed quotation (customer business details, prices, delivery addresses, possibly the signer's role) | Signed PDF in storage, backup and DocuSeal |

No special personal information is intended. The vendor DPA notes customers may include some in documents; the feature is for
quotations only.

## 4. Questions

### A. POPIA roles and obligations
1. Confirm the operator / responsible-party analysis above, and that the customer's lawful basis for sending a quotation for signature is contract (s11(1)(b)), with legitimate interests for audit-trail data. Do we need a written operator agreement with every customer (s20-21), and what must it contain beyond what we propose?
2. **Notice** (s13, s18): who must give the signer notice, and what should the page and email say (identity of the responsible party, purpose, recipients, cross-border transfer, retention, rights)? We would show a short notice on the signing page and email.
3. Our security measures (s19): encryption in transit and at rest, access control with MFA, private buckets, signed internal requests, allow-listed logging, off-site write-once backup, a documented recovery test. Is anything more expected?
4. Are the transactional email provider and the hosting providers operators needing their own written agreements? (Email provider location to be confirmed on our side.)

### B. DocuSeal EU DPA and Terms (documents supplied: the DPA PDF DocuSeal sent us, and the public Terms)
Our extraction is in `docs/esign-docuseal-dpa-terms-review.md`. Points we ask you to decide:
1. **Binding on acceptance.** The DPA becomes binding when the account accepts the Terms; it needs no separate signature. Is that acceptable?
2. **Liability.** The Terms cap DocuSeal's liability at the fees paid in the previous 12 months (roughly USD 250-350 at our volume), with **no exceptions, including data breach**, aggregated across Terms and DPA. The customer indemnity is one-sided and includes compliance with our instructions (DPA 2.3). Governing law is Delaware with arbitration; the SCCs are under Irish law. Acceptable for a low-volume pilot? How should Spark limit its own liability to customers accordingly?
3. DocuSeal may amend the Terms when posted and may suspend without notice. We will not promise availability. Anything else to say to customers?
4. DocuSeal is an independent controller for account and usage data and may create de-identified aggregates (DPA 2.4, 2.5). Acceptable? We have asked DocuSeal informally about model training and have no written answer.
5. Sub-processor changes: general authorisation, 14 days' notice by email, right to object with refund. Accept?
6. DocuSeal has confirmed by email that signer data on the EU cloud is stored and processed only on AWS Ireland, and that remote support access from outside the EU may occur under the SCCs. Is the email enough or should it be in the DPA?

### C. Cross-border transfer (POPIA s72)
1. Storage in the EU (DocuSeal Ireland, Supabase Ireland, backup eu-west-1). The DPA uses the EU Standard Contractual Clauses (Module 2 or 3), is silent on POPIA and South Africa, and its supervisory-authority wording assumes an EU or Article 3(2) exporter. Is it a "binding agreement" providing adequate protection under s72(1)(b)? Do we need a POPIA addendum or further assurance from DocuSeal?
2. Remote access from outside the EEA (including the USA) for support and engineering. Acceptable with disclosure?
3. Are transfers from South Africa to Ireland and onward to the USA by DocuSeal and its US sub-processors (billing, CRM, error logging, email) adequately covered?

### D. Validity of the electronic signature (ECTA)
1. Our signature is a **standard electronic signature** (typed or drawn name, bound to the signer by a single-use email code, with an audit trail of identity, email, IP, timestamps, document hashes and the code event). Is that sufficient for a **quotation or sales agreement for goods** (ECTA s13, s15 evidential weight)? Which common categories need an **advanced** signature or are excluded (we understand suretyships and some land-related agreements)? Should we state those limits to customers?
2. What evidence should we keep and be able to produce (signed PDF, audit log, hashes, OTP event, timestamps, quotation snapshot)? Is anything missing?
3. We mark the quotation text as "signed as printed by Cin7 on [date]" and refuse signing if the printed PDF does not match the quotation data. Does that help or hinder enforceability?

### E. Seven-year retention (provisional)
Our position: **retain the signed record seven years from signature**, subject to your advice, with **legal hold** and then deletion.
What we found: the Tax Administration Act s29 sets **five years** from the return or period end (longer if audit, objection or appeal is pending); the Prescription Act gives three years for ordinary contract debts; we could not confirm a statutory seven-year period for these records (the Companies Act figure applies to a company's own records and its application here is unclear to us). Seven years is conventional and is our extra margin.
1. Is seven years justified as policy, or should it be five, or measured from a later date (contract end or final invoice)? As operator, should the customer choose the period and we apply it?
2. **Practical constraint:** the off-site backup uses write-once Object Lock. In compliance mode it **cannot be shortened or deleted early even by us**. We therefore start in governance mode (administrators can correct a mistake) and switch to compliance mode only once you have confirmed the period. Is that acceptable, and what must the notice say?
3. Records of the owner's own legal holds (we can freeze deletion on written request, audited).

### F. Deletion and erasure
1. DocuSeal can delete a submission on request ("permanent" deletion, confirmed by DocuSeal in writing: removes documents and data; backups keep the data for **30 days**; only signed-PDF checksums remain in logs; the DPA gives an outer limit of 60 days after termination). We have designed (not built) a controlled workflow: delete DocuSeal's copy N days after completion only after our copy and the locked backup are verified, no legal hold exists, and the customer approves a batch. Is deleting the vendor copy at 30 days advisable, or should it be kept for the retention period?
2. **Erasure requests** (s24) during the retention period: we propose refusing in writing, restricting processing, and deleting at expiry. Is that correct given a legal retention reason, and is the locked backup compatible with s14(5) (destruction "as soon as reasonably practicable") if it cannot be deleted before expiry? We have not found South African guidance.
3. On customer closure: deletion of the customer's evidence is blocked while any legal hold or retention period is running. Is that defensible?

### G. Breach obligations
1. As operator, our duty to notify the responsible party "immediately" (s21(2)) against DocuSeal's DPA, which says "without undue delay" (its separate policy says 72 hours). How should our operator agreement allocate notification so customers can meet s22 ("as soon as reasonably possible")? Who notifies the Information Regulator and data subjects, and on whose template?
2. Our incident process: high-severity alerts page two engineers during business hours (acknowledge within one hour); a security incident follows our existing incident-record practice. Is a documented response timeline expected by customers?
3. Signed-evidence integrity failures (hash mismatch, tenancy mismatch) are treated as potential security compromises. Agree?

### H. South African hosting and a possible second provider
Background: we plan to launch with DocuSeal's EU cloud only. We are considering whether to add a **South African provider** later and
to route each customer organisation to one provider or the other by a setting we control (not by guessing the signer's location).
We have not chosen a provider, researched costs, or contacted any vendor. What we found (secondary sources only, please verify):
no South African law prohibits storing or processing e-signature data outside South Africa; advanced electronic signatures (ECTA
s37) come only from accredited providers (for example LAWtrust/Altron and TrustFactory; we did not verify the current list) and are
needed for categories such as suretyships, not for quotations.
1. Is South African hosting legally or practically advisable for any customer type (for example public sector, financial services, regulated entities), or is it a commercial preference only?
2. Would South African hosting change or simplify the s72 analysis in topic C, and would it change the retention, deletion or breach analysis in E to G?
3. If we later sign categories that need an **advanced** signature, what must the provider and our process provide (accreditation, certificate, evidence), and should that be a separate product with separate terms?
4. Is routing by **customer organisation** (set by us, recorded on each request) the right basis, or does the signer's residence matter for notices and transfer rules? What must the signer notice say when two providers are in use?
5. Does running two providers need a second operator and sub-operator chain, a second privacy-notice disclosure and a second breach path? Any reason not to start with one provider?
6. If a customer demands South African-resident data, is **self-hosting an open-source signing platform on South African infrastructure** acceptable to you in principle, given that we would then be the operator of the platform (licence terms to be checked separately)?

## 5. Other points for your or our accountant's attention
- **VAT:** DocuSeal bills in USD without VAT under reverse charge. Whether Spark must account for VAT on imported services is a question for our accountant.
- **SARS s30(2):** whether storing tax-relevant records outside South Africa (Ireland) needs authorisation, and whether quotations are tax records.

## 6. What we will give you
- The DocuSeal EU DPA (PDF received from DocuSeal) and the public Terms of Service (updated 14 March 2026); our extraction of both.
- A one-page data-flow diagram and the retention and deletion design (`docs/esign-production-release-plan.md`, sections 2.7 and 5; `docs/esign/infra/vendor-document-deletion-workflow.md`).
- DocuSeal's written answers (`docs/esign-docuseal-answers.md`) and its sub-processor statement.
- On request: the system design record and test results. No customer data or credentials are included in any of this.

## 7. Timing
Items marked [gate] are needed before we create the DocuSeal account and run a first live signing with an internal quotation to a
mailbox we control (no customer involved). Please tell us if you need any section split off or prioritised differently.

## 8. Documents we would like from you
1. Operator (data processing) agreement template for our customers, covering the sub-operator chain and breach allocation.
2. Signer notice text for the signing page and email.
3. Privacy-notice additions and a retention schedule entry for signed quotations.
4. Written view on the DocuSeal Terms and DPA acceptance and any addendum to request.
