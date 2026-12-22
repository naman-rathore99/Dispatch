# FlowLedger Security Specification

## 1. Data Invariants
1. Every document in `items`, `purchaseOrders`, `dispatches`, `productionRuns`, and `timelineEvents` belongs strictly to `ownerId == request.auth.uid`.
2. Write operations require a signed-in user with `request.auth.token.email_verified == true`.
3. Every document ID matches `^[a-zA-Z0-9_\-]+$` and has length `<= 128`.
4. All dates (`orderDate`, `dueDate`, `dispatchDate`, `startDate`, `targetDate`, `eventDate`) match `^\d{4}-\d{2}-\d{2}$`.
5. `createdAt` on create and `updatedAt` on create/update must equal `request.time`.
6. `ownerId` and `createdAt` are immutable across updates.
7. Terminal PO statuses (`fulfilled`, `cancelled`) and terminal production statuses (`completed`) cannot be mutated back by client updates.
8. `dispatches` and `timelineEvents` are append-only (no client update) and strictly validated on create.
9. `users/{userId}` only stores non-PII minimal profile fields and is strictly readable/writable by `request.auth.uid == userId`. Role is forced to `'owner'` on create and immutable on update.
10. `list` queries on every collection enforce `resource.data.ownerId == request.auth.uid` (never blanket `isSignedIn()`).
11. `purchaseOrders` enforce `dispatchedQty >= 0`, `remainingQty >= 0`, `orderedQty > 0`, and `dispatchedQty + remainingQty == orderedQty`.
12. `sharedSnapshots/{shareId}` enforces unguessable IDs (`size >= 24`) on create, owner-only `list`/`create`/`update`/`delete`, bounded list sizes (`<= 300`/`600`), zero PII/ownerId inside nested snapshot records, and `get` access strictly when `active == true` (or by the owning `uid`).

## 2. The "Dirty Dozen" Payloads (Expected: PERMISSION_DENIED)
1. **Identity Spoof on Item Create**: `ownerId: "victim-uid"` by attacker `"attacker-uid"`.
2. **Unverified Email Write**: Valid item payload with `request.auth.token.email_verified == false`.
3. **Shadow Field Injection on PO**: PO create with extra key `isAdminApproved: true`.
4. **Oversized String Poisoning**: `notes` of 10,000 characters on a DispatchLog.
5. **Invalid Path ID**: `items/bad$id!with*symbols`.
6. **Client Timestamp Forgery**: `createdAt` set to a past timestamp instead of `request.time`.
7. **Arithmetic Mismatch on PO**: `orderedQty: 100, dispatchedQty: 30, remainingQty: 90`.
8. **Mutate Terminal PO**: Update a `purchaseOrders` doc whose existing `status == "fulfilled"`.
9. **Modify Immutable Audit Log**: Update an existing document in `timelineEvents`.
10. **Cross-User Profile Read**: `get` on `/users/other-user-id`.
11. **Unscoped List Query**: `list` query on `/items` or `/sharedSnapshots` without `where('ownerId', '==', uid)`.
12. **Short/Guessable or Revoked Share Link**: Creating `/sharedSnapshots/abc` (`size < 24`), or reading a revoked (`active: false`) snapshot as a non-owner.
13. **Viewer Write Attempt**: Any unauthenticated or non-owner `create`/`update`/`delete` against any collection or `/sharedSnapshots/{shareId}`.
14. **Self-Assigned Privilege Escalation**: Update `/users/{uid}` changing `role` from `"owner"` to `"admin"`.
