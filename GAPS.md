# Gaps: partner menu sync

- There is no separate "store closed" switch in the POS. The only store-level availability state is `channel_ordering_paused`, so that is what partners receive as open/closed. Opening hours or shift-based closing would need a product decision.
- The store-open baseline is unknown after a restart, so the first settings change after startup always pushes the current state; a pause toggled while the app was off is not replayed until the next settings change or full menu sync.
- Menu pushes do not remove partner-side items that left the catalog and do not delete old mappings; real adapters decide how to retire items.
- Images, tax and per-partner price markups are not part of the snapshot.
