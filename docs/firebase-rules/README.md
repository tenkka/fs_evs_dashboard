# Firebase rules for the Assistant chat history + File Manager

> ⚠️ **MERGE, NEVER REPLACE.** The two `*.snippet` files are **additions**. They go *inside* the
> client's existing rules, after the last existing rule. Pasting a snippet **instead of** the existing
> rules would lock every existing page (Users, Shifts, Manuals, Weekly Photos, …) out of its data.

Files in this folder:

| File | What it is |
|---|---|
| `firestore.rules.snippet` | Blocks to add inside `match /databases/{database}/documents { … }` |
| `storage.rules.snippet` | Blocks to add inside `match /b/{bucket}/o { … }` |
| `firestore.rules.current`, `storage.rules.current` | Backups of the client's rules **before** the change (don't commit them) |
| `storage-cors.json` | Optional bucket CORS (only for the Download button) |

The snippets only match the **new** paths — `assistantChats` (+ `messages`), `fileManagerFolders`,
`fileManagerFiles`, and Storage `fileManager/` — and their functions are prefixed `fmw` so they can't
collide with existing functions. Because rules grant access if **any** `allow` matches, adding them can't
remove access the existing app has today.

## Steps

1. **Back up first.** In the client console, open Firestore → Rules and Storage → Rules. Copy each full text into `docs/firebase-rules/firestore.rules.current` and `storage.rules.current`. Save these backups (don't commit them) and also keep a copy outside the repo. The revert script restores rules from them.
2. **Merge, don't replace.** In the console editor, place the cursor **inside** the existing `match /databases/{database}/documents {` block (Firestore) or `match /b/{bucket}/o {` block (Storage), **after the last existing rule**, and paste the snippet. **Every line that was there before must still be there.**
3. **Check that nothing breaks before publishing**, using the console's **Rules Playground**:
   - (a) A signed-in admin can still `get` `/users/<their uid>` and an existing doc in `facility`, `shifts`, `weeklySpending` (unchanged access).
   - (b) A non-owner can't `get` another user's `/assistantChats/<id>`.
   - Then **Publish**.
4. **Storage:** the snippet uses Firestore cross-service rules (`firestore.get`), which need `rules_version = '2';` at the top of the Storage rules. **Check the first line of the client's current Storage rules.** If it already says `rules_version = '2';` (the default for Firebase projects), just add the snippet. **If it doesn't, stop and don't change the version yourself** — version 2 changes how existing `{path=**}` wildcards match; send the current rules to the developer for review first. Then merge, test and publish the same way. The console asks once to grant Storage access to Firestore: that only adds a read permission for rules evaluation; it changes no data.
5. **Rollback:** both Rules tabs keep a version history. **Restore** the previous version, or paste the `*.current` backup.
6. **CORS (optional).** CORS settings **replace** the bucket's existing CORS list. So:
   - first run `gcloud storage buckets describe gs://<bucket> --format="default(cors_config)"`;
   - add any existing entries into `storage-cors.json`;
   - then `gcloud storage buckets update gs://<bucket> --cors-file=docs/firebase-rules/storage-cors.json`.
   - If you skip this, Download shows "Use Open instead" and nothing else is affected.

## Where exactly to paste

**Firestore** — in the current rules, the last existing rule is the `match /{path=**}/targets/{targetId} { … }`
block. Paste the whole `firestore.rules.snippet` on the empty lines right after that block's closing `}` and
**before** the two closing braces that end `match /databases/{database}/documents {` and `service cloud.firestore {`.

**Storage** — in the current rules, the last existing rule is `match /manuals/{allPaths=**} { … }`. Paste the
whole `storage.rules.snippet` right after that block's closing `}` and **before** the two closing braces that
end `match /b/{bucket}/o {` and `service firebase.storage {`. The current first line is already
`rules_version = '2';` — leave it as it is. The existing deny-all `match /{allPaths=**} { allow read, write: if false; }`
stays; it doesn't block `fileManager/` because any matching `allow` grants access.

## Notes for the client (not changed by this work)

- `certificates/` has no Storage rule today (only the deny-all applies). That is pre-existing and out of scope.
- `users/{userId}` currently allows `write` by the user themself, so a user could change their own `role`
  field. The File Manager's admin check (and the existing `budgets` rules) read that field. Tightening it is
  the client's decision and out of scope here.
