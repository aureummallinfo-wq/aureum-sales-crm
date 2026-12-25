# Lead Bank release retry

The application fix is the verified PR #90 release at `4544b9d0c55e733d8033b5be47411b84d1d10b45`.

The first deployment stopped before cutover because the previous container slot was occupied. The stopped rollback was preserved as `aureum-sales-crm.rollback-13724414a646d08648e588f0aa75340e75ab5980` after verifying the active container and readiness. See the [rollback inspection](https://github.com/aureummallinfo-wq/aureum-sales-crm/actions/runs/51781590273) and [preservation run](https://github.com/aureummallinfo-wq/aureum-sales-crm/actions/runs/51781724394).

This retry adds documentation only. Use the protected deployment workflow with the current-schema gate. No database migration is requested.
