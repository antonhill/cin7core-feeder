// Classification of EVERY public table for the NewQuip -> dedicated-database transfer.
// copy-org.mjs refuses to run if a public table exists that is not classified here, so a future migration that adds a table
// forces an explicit decision (copy / re-sync / exclude) instead of silently being left behind.
//
// Tiers copied by default: core, reference, ops.   Optional: cache_small (--with-cache-small), cache_large (--with-cache-large).
// Everything else is `excluded` with a stated reason.

export const CORE = [ // NewQuip / projects / approvals / roles: the system of record. MUST copy.
  'newquip_company_profiles', 'newquip_fx_rates', 'newquip_indicative_price_snapshots', 'newquip_package_mappings', 'newquip_pricing_revisions',
  'newquip_project_template_versions', 'newquip_project_templates', 'newquip_quote_customers', 'newquip_quote_documents', 'newquip_quote_responses',
  'newquip_quote_sends', 'newquip_quotes', 'newquip_response_evidence', 'newquip_response_links', 'newquip_response_reviews',
  'projects', 'project_variations', 'project_variation_stages', 'project_variation_schedule_amendments', 'project_stages', 'project_stage_allocations',
  'project_progress_events', 'project_claims', 'project_claim_lines', 'project_claim_cin7_postings', 'project_cin7_links', 'project_cin7_sale_links',
  'project_cin7_sale_creations', 'project_cost_entries', 'project_deliveries', 'project_delivery_allocations', 'project_delivery_events',
  'project_milestone_confirmations', 'project_opening_commitments',
  'approval_requests', 'approval_events', 'approval_notifications', 'approval_policies', 'approval_policy_events', 'approval_settings',
  'org_functional_roles', 'org_functional_role_events',
]
export const REFERENCE = [ // tenancy + connection + audit. MUST copy (credential columns are copied as opaque ciphertext, never decrypted).
  'organizations', 'org_members', 'cin7_instances', 'activity_log', 'org_member_module_audit',
]
export const OPS = [ // idempotency evidence for Cin7 writes; copy so a retry after cut-over cannot double-post.
  'po_creation_claims', 'quote_creation_claims', 'stock_transfer_creation_claims',
  'quotes', 'quote_lines', // Toolbox quotes: projects.quote_id references them (FK), so they travel with the projects
]
export const CACHE_SMALL = [ // Cin7 master-data caches the NewQuip UI reads constantly (customer lookup, catalogue). Re-sync is the alternative.
  'uoms', 'categories', 'category_instances', 'products', 'price_tiers', 'customers', 'customer_addresses', 'customer_contacts',
  'suppliers', 'supplier_addresses', 'supplier_contacts', 'customer_sync_state', 'supplier_sync_state', 'sync_state',
]
export const CACHE_LARGE = [ // Cin7 transactional caches. Default = re-sync from Cin7 after cut-over (read-only calls); copy only if the sync window is unacceptable.
  'sales', 'sale_lines', 'sale_order_lines', 'sale_pick_pack_lines', 'sales_sync_state', 'purchases', 'purchase_order_lines', 'purchase_receipt_lines',
  'purchases_sync_state', 'product_availability', 'assembly_builds', 'assembly_bom_lines', 'assembly_consumption_lines',
  'production_orders', 'production_operations', 'production_bom_versions', 'production_bom_operations', 'production_bom_items',
  'supplier_plan_created_po_lines', 'box_label_print_state', 'ship_by_change_notifications', 'ship_by_change_pending', 'ship_by_notification_reps',
  'ship_by_notification_settings', 'bom_alert_notifications', 'bom_alert_settings', 'picking_calendar_settings', 'purchase_planner_settings',
  'custom_reports', 'order_fulfillment_export_columns',
]
export const EXCLUDED = { // table -> reason
  push_jobs: 'transient job queue; recreated by the app', pull_jobs: 'transient job queue', sync_locks: 'runtime lock rows', sync_route_locks: 'runtime lock rows',
  sync_route_attempts: 'runtime telemetry', cin7_rate_limits: 'runtime token buckets, no org_id', billing_checkout_tokens: 'Toolbox billing, not used by NewQuip',
  import_batches: 'Toolbox import tooling', import_rows: 'child of import_batches', super_admins: 'platform-level (cross-org) privilege list; re-grant deliberately in the new project',
  organization_scorecards: 'LBL warehouse scorecard assignment (other customer)', scorecard_actions: 'LBL warehouse scorecards', scorecard_definitions: 'platform scorecard definitions (seeded by migrations)',
  scorecard_metric_definitions: 'seeded definitions', scorecard_metric_results: 'LBL warehouse scorecards', scorecard_reviews: 'LBL warehouse scorecards', scorecard_review_events: 'LBL warehouse scorecards (0121 audit; surfaced by the unclassified-table guard)', scorecard_sections: 'seeded definitions',
}
export const TIERS = { core: CORE, reference: REFERENCE, ops: OPS, cache_small: CACHE_SMALL, cache_large: CACHE_LARGE }

export function selectedTables({ withCacheSmall = false, withCacheLarge = false } = {}) {
  return [...CORE, ...REFERENCE, ...OPS, ...(withCacheSmall ? CACHE_SMALL : []), ...(withCacheLarge ? CACHE_LARGE : [])]
}
export function classified() {
  return new Set([...CORE, ...REFERENCE, ...OPS, ...CACHE_SMALL, ...CACHE_LARGE, ...Object.keys(EXCLUDED)])
}
/** Row filter per table. Everything org-scoped uses org_id; the two tables whose scoping column differs are listed here. */
export function orgFilter(table) { return table === 'organizations' ? 'id = $1' : 'org_id = $1' }
