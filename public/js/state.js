// The page's shared state.

export const reviewsCache = {};

// Shared by several parts of the page (each was a top-level "let" in the old single file).
export const state = {
  cfg: { clubName: 'VHS Time', authName: 'Authentik', intervalDays: 14, keepRounds: 0 },
  me: null,
  S: null,
  socket: null,
  route: 'home',
  watchWeek: null,
  party: null,
  draft: { movieId: null, rating: 0, body: '' },
  reviewEditing: null, // the movie whose saved review is open for editing (see home.js, "Your rating")
  lib: null,
  watchMode: 'group',
  rateOpen: false, // the watch page's rating line, opened
  ps: { key: '', q: '', results: [], page: 0, totalPages: 0, loading: false, error: '', note: '', token: 0 },
  searchTimer: null,
  attachChoice: '',
  handToChoice: '',
  adminSettings: null,
  radarrMeta: null,
  installPrompt: null,
  pushOn: false,
};
