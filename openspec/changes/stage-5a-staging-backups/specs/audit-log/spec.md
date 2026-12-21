# Spec Delta

## ADDED Requirements

### Requirement: Re-erasure after a restore recorded
Each erasure that `npm run restore:finish` re-applies SHALL write one `account.erased` entry with no actor account, the actor label `cli:restore`, the target's account ID and only the role in its details, in the same transaction as the erasure.

#### Scenario: Re-erased resident
- **WHEN** `restore:finish` erases a resident again after a restore
- **THEN** one new `account.erased` entry has the actor label `cli:restore`, the resident's account ID as target, and only the role in its details
