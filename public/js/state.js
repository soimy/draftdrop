export const state = {
  route: {
    page: "home", // home | project
    slug: null,
    section: "main", // main | tracks | sketches | references | stages
  },
  auth: {
    authenticated: false,
    scope: null,
    projectId: null,
  },
  // Dashboard data
  projects: [],
  globalStorage: null,

  // Active project data
  project: null,
  role: {
    isAuthor: false,
    canManage: false,
    canUpload: false,
    canAdmin: false,
  },
  expired: false,
  storage: null,
  pendingAccessRequests: 0,
  items: [],
  relations: [],
  comments: [],

  // Wall UI state
  query: "",
  sort: "custom", // custom | rating | newest | stage | starred
  minRating: 0,
  starredOnly: false,
  showHidden: false,
  cols: 3,
  wallGray: false,
  sketchesCollapsed: false,
  trackPreviewId: {}, // { [trackId]: itemId }
  batchMode: false,
  selectedIds: new Set(),

  // Lightbox UI state
  lbList: [],
  lbIndex: -1,
  lbBg: "white",
  lbUserPickedBg: false,
  lbGray: false,
  lbGuide: false,
  lbPanelOpen: true,
  lbPinMode: false,
  lbShowPins: true,
  lbReviewFilter: "all",
  lbActiveCommentId: null,
  lbPendingPin: null,
  lbPanelTag: "idea",
  lbCompareMode: null, // null | 'side' | 'slider'
  lbCompareTargetId: null,
  lbCompareSplit: 50,
  zoom: 1,
  panX: 0,
  panY: 0,
  reviewer: "",
};

export function loadLocalPrefs() {
  try {
    const raw = localStorage.getItem("dd_ui_prefs_v2");
    if (!raw) return;
    const p = JSON.parse(raw);
    if ([2, 3, 4].includes(p.cols)) state.cols = p.cols;
    if (typeof p.reviewer === "string") state.reviewer = p.reviewer;
  } catch {
    // ignore
  }
}

export function saveLocalPrefs() {
  try {
    localStorage.setItem(
      "dd_ui_prefs_v2",
      JSON.stringify({
        cols: state.cols,
        reviewer: state.reviewer,
      }),
    );
  } catch {
    // ignore
  }
}

export function getItemComments(itemId) {
  return state.comments.filter((c) => c.itemId === itemId);
}
