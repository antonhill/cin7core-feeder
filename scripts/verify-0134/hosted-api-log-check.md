# 0134: API-log check for anonymous requests (run on the TEST environment before, and on Production only after separate approval)
Goal: find any legitimate anon-key caller that depends on the old "empty result" behaviour.
Supabase MCP `query_logs` (service `api`) or Dashboard > Logs > API Edge Logs, last 7 days:
```sql
select cast(timestamp as datetime) as ts, event_message, metadata.request.method as m, metadata.request.path as path
from edge_logs cross join unnest(metadata) as metadata cross join unnest(metadata.request) as request
where path like '/rest/v1/%' and (request.headers.apikey is not null)
  and metadata.request.headers[offset(0)].authorization is null  -- no user JWT => anon-only request
order by timestamp desc limit 200
```
(Edge-log schema varies; if the query shape is rejected, filter the UI by path `/rest/v1/` and absence of an Authorization user token.)
Also search Postgres logs for `permission denied for function is_org_` after applying: any hit is an anon (or other unexpected) caller to investigate.
Pass = zero anon requests to `/rest/v1/*` (Auth endpoints `/auth/v1/*` are expected and unaffected).
