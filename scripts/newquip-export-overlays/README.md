# NewQuip export overlays

Files here REPLACE the same path in the NewQuip filtered export (scripts/newquip-export-dry-run.mjs). They exist only
because two shared Toolbox pages reference Spark's SaaS marketing and billing features, which are not part of a
dedicated NewQuip deployment. They never change the repository's own code. Each overlay is a proposed
`DEPLOYMENT_PROFILE=newquip` behaviour; replacing them with a real profile switch in shared code is Phase 1 work item S1.
