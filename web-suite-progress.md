---
name: web-suite-progress
description: Not Tested web run on herdbased_test_suite finished 2026-12-22 (HB_314-840), helper facts and Korah actions added
metadata:
  type: project
---

Run order the user asked for: finish all Not Tested web cases (tab `herdbased_test_suite`), then the remaining mobile cases (tab `herdbase360_mobile_app_test_suite`).

**Web part DONE 2026-12-22:** every Not Tested case HB_314-840 now has a result (Pass / Fail / Blocked). Blocked ones need an empty farm, downloads (CSV/Export), print preview, or a fix first (egg collections HB_418, hatchery set HB_441, PO create HB_746, financing list HB_730). Account tester002 (Zero Farm) now holds lots of test data and its password is back to Tester002! after the HB_834 change-and-revert (logged in tests/secrets).

**Korah changes:** added `select` (for `<select>`, matches option label) and `upload` (setInputFiles, value = absolute path) actions in execution_engine_service.ts + protocol.ts. tests/CLAUDE.md still does not list them.

**Gotchas:** Print QR / Print Label / statement Print open Chrome print preview that blocks CDP - close tabs via http://127.0.0.1:9222/json/close/<id>. Refs renumber after every re-render: re-snapshot before each click/submit. Custom toggle switches: click the wrapping label (`css=label:has(input[type=checkbox]) >> nth=N`), not the hidden input. Toasts disappear fast: poll the tree every 0.3s. Helpers in %TEMP%\kscratch\w.py.

**Next:** finish remaining mobile cases (Google sign-up HB_032/053 and offline HB_057 need the user; poultry/ask/scan/reports/more/farm office/plans batch 2; goat/sheep/fish batch 3), then cleanup (stop workers by PID, restore phone animation scales and stay_on_while_plugged_in, delete logs screenshots).
