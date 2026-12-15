# Standard: assumptions

## Invariants

- INV-001: Exports never exceed 10,000 rows.
  - Compiled: property#exports-bounded
  - Assumes: invoices never exceed 10,000 rows - checked by AX-42
  - Assumes: the export worker has 512 MB of memory
- INV-002: Every list reaches an empty state.
  - Manual: visual judgement
  - Assumes: the API answers within 2 s - checked by Manual: staging probe
