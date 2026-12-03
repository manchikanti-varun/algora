/**
 * In-process counter of course-content writes (chapters, problems, catalog). Cache keys include it, so any write handled by
 * this replica invalidates its cached content immediately. Other replicas pick the change up when their entries expire.
 */
let version = 0;
export const contentVersion = () => version;
export const bumpContentVersion = () => { version++; };
