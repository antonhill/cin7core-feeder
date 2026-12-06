# DocuSeal EU: DPA and Terms of Service review for counsel (2026-12-06)

Sources read: the EU DPA PDF DocuSeal sent (16 pages, last updated 28 Aug 2026) and the public Terms of Service (last updated
14 Mar 2026). This is an engineering extraction for counsel, **not legal advice**. Nothing has been signed, accepted or bought.

## The point that changes the sequence
**The DPA binds when the Company "enter[s] into the Principal Agreement" (the Terms of Service) or executes it.** Creating even a
free DocuSeal EU account means accepting the Terms, and with them the DPA. So "do not sign the DPA yet" also means "do not
create the EU account yet". The signature blocks are "for reference purposes only".

## What the DPA says (section numbers from the PDF)
| Topic | Terms | Assessment |
|---|---|---|
| Parties | **DocuSeal LLC, Chicago, Illinois, USA** is the processor (preamble, Annex I). Applies to the Services at docuseal.eu | US entity, EU-hosted service |
| Roles | Company is controller, or processor for its own customers (recital A; SCC Module Two or Module Three, 11.2) | **Fits Spark's chain** (Toolbox customer = controller, Spark = processor, DocuSeal = sub-processor) |
| Instructions | Processes only on documented instructions (2.1.2). Company must provide all notices, consents and legal bases (2.3) | Flow these into Toolbox customer terms and the signer notice |
| Customer indemnity | Company indemnifies DocuSeal for breach of 2.3 and for DocuSeal's compliance with the Company's instructions (2.3) | **One-sided; counsel decision** |
| DocuSeal as controller | Independent controller for Account Data and Usage Data, including to "improve the Services", and may generate aggregated or de-identified data (2.4, 2.5) | Accept or negotiate: confirm the audit-trail IP and device data stays "Company Personal Data" |
| Sub-processors | General authorisation; list on a web page that **is** Annex III as it changes; 14 days' notice by email to the account administrator; right to object, and if unresolved the Company may terminate with a refund of prepaid fees (5, Schedule 1 3(b)) | Use a monitored role mailbox as account admin so notices are not missed |
| Transfers | SCCs Module Two or Three, UK Addendum, Swiss adaptations; US sub-processors rely on EU-US Data Privacy Framework certification or SCCs (11.2). SCC law and courts: **Ireland** (Schedule 1 3(e), (f)) | **No mention of POPIA or South Africa.** Clause 13 supervisory-authority options assume an EU or Article 3(2) exporter; they may not map onto a South African exporter. Counsel: is this a binding agreement giving adequate protection for POPIA s72, or is a POPIA addendum needed? |
| Residency | Hosted in EU data centres (AWS Ireland); no intentional storage outside the EEA except listed sub-processors; **remote access from outside the EEA allowed** for support, maintenance, security and continuity, under access controls (11.5, Annex II: personal data masked where feasible) | Accept and disclose, or object |
| Breach | "Without undue delay" after becoming aware, with content to meet reporting duties (7.1). DocuSeal's separate breach policy says 72 hours | **Prefer the DPA wording; ask DocuSeal to confirm the DPA controls.** Still allows more delay than our own duty to tell customers promptly |
| Data subject help, DPIA | Assistance, may charge a reasonable fee unless caused by DocuSeal (6, 8) | Acceptable |
| Deletion or return | Within **60 days** after termination, closure or a written deletion request, except routine backups and logs; may keep data to defend legal claims; export first via API; deletion confirmed by email on request (9). DocuSeal told us backups keep deleted data for 30 days and only checksums remain in logs | Consistent with the vendor-copy deletion workflow; the 60-day outer limit is the legal figure |
| Audit | On request; reports and certifications may satisfy it; on-site only if those are insufficient; once per 12 months; Company pays (10) | Acceptable for this scale |
| Security | Annex II: encryption, MFA, logging, penetration testing, backups, SOC 2 and ISO 27001 hosting; certifications available on request under confidentiality | Read the SOC 2 report (downloadable) |
| Liability, law | Liability is subject to the Terms and **aggregated across the Terms and the DPA together** (12.4); governing law is that of the Terms (12.5); neither side bears the other's regulatory fines for its own violation (12.6) | See Terms below |

## What the Terms of Service say (relevant points)
| Topic | Terms | Assessment |
|---|---|---|
| Law and forum (12) | **Delaware law; exclusive Delaware courts**, and also binding AAA arbitration with a class-action waiver; the two are not reconciled in the text | Counsel decision. For a cheap, low-volume service the practical remedy is cancelling |
| **Liability cap (10)** | Indirect and consequential damages excluded; cap is **what the customer paid in the preceding 12 months**, with **no carve-outs** | At about 40 documents a month this is roughly **USD 250-350**, for everything including a data breach. DocuSeal's liability to Spark is effectively nil. Spark's own liability to its customers must not exceed what Spark can recover |
| Indemnity (11) | Customer defends and indemnifies DocuSeal for claims from its use of the service; DocuSeal may take over the defence | One-sided; counsel |
| Fees (5, 8) | Subscription in advance; API usage monthly in arrears; **non-refundable**; DocuSeal may change fees with notice effective next billing cycle; cancel at the end of the cycle | Prefer monthly billing until the live test passes |
| Changes (2) | DocuSeal may amend the Terms at any time, effective when posted; "reasonable efforts" to notify; continued use is acceptance | Monitor; re-review on notice |
| Suspension (7, 8) | May suspend or terminate **immediately, without notice** for violations | Ties to the no-SLA operating plan: no promised availability to customers |
| Data (6, 8) | Customer owns its content; deleting the account permanently deletes all data (no timing); export on termination is not in the Terms (the DPA gives export by API) | Export before any termination; the DPA covers it |
| E-signature validity | Not stated; no legal advice (9) | ECTA and evidence questions remain with counsel |
| AI training | Not mentioned in the Terms; the DPA allows aggregated or de-identified data (2.4) | Ask DocuSeal to confirm in writing that customer documents are not used to train models |

## Decisions for counsel (refer these; each with a recommended default)
1. **Accept Terms + DPA as the contract?** Default: yes for a low-volume pilot, **provided** items 2-4 are accepted. Do this **before** creating the EU account, because creating it accepts them.
2. **Liability cap of 12 months' fees, no carve-outs, one-sided indemnity.** Default: accept (small spend), and manage downstream exposure in Spark's own customer terms (item 8). Counsel may ask for a carve-out for data protection breaches; DocuSeal has not offered one.
3. **POPIA s72 and the SCC mapping.** Is the SCC-based DPA (Irish law) an adequate "binding agreement", and is a short POPIA addendum needed? Default: ask DocuSeal for a POPIA addendum or confirmation that SCCs plus "data protection laws of any other country" cover it; accept if counsel is satisfied.
4. **Remote access from outside the EEA, 14-day sub-processor notices, DocuSeal's controller role for usage data.** Default: accept with disclosure in the privacy notice and signer notice.
5. **Breach notification.** Default: rely on the DPA's "without undue delay", ask DocuSeal to confirm it controls over the 72-hour policy.
6. **Delaware law, forum and arbitration.** Default: accept; no practical alternative.
7. **Written confirmations to request** (low cost, from the same DocuSeal contact): sub-processor statement as a DPA side letter or email on record (we have it in the 13:21 UTC email); no use of customer documents to train models; the 60-day deletion applies to the EU system.
8. **Spark's own contract chain.** Update Toolbox customer terms and the signer notice: DocuSeal as sub-processor, EU hosting, 60-day and 30-day deletion behaviour, no availability guarantee, Object Lock backups, retention period (L1).
9. **Accountant, not counsel:** VAT on imported services from a US vendor billing USD under reverse charge.
10. **SARS s30(2)** for storing tax-relevant records outside South Africa (EU bucket, EU DocuSeal): do quotations qualify?
