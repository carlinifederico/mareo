import { Store } from './store.js';
import { showProjectLinksDropdown } from './modal.js';
import { showAddProjectModal } from './sidebar.js';
import { icon } from './icons.js';
import { openContextMenu } from './context-menu.js';

const GRID = 24; // matches the dot background in CSS
const CLICK_DRAG_THRESHOLD = 4; // px movement before a click becomes a drag

// Pinned row layout (world coordinates, offset is persisted in Store)
const PIN_STEP     = 264; // 11 * GRID — horizontal spacing between pinned cards
const PIN_HEADER_H = 28;  // label strip height above pinned cards

// Mobile breakpoint — keep in sync with css/style.css mobile media queries
const MOBILE_BP = '(max-width: 640px)';
function isMobileBoard() { return window.matchMedia(MOBILE_BP).matches; }

let dragState = null;
let marqueeState = null;
let pendingClick = null;
let boardZoom = 1;
let boardCentered = false;
const selectedIds = new Set();

// Mobile board search query (persists across re-renders)
let mobileSearch = '';

// Remember the note id just created via Enter, so we can focus it after re-render
let focusNoteIdAfterRender = null;

function snap(v) { return Math.round(v / GRID) * GRID; }

function ensureBoardAddProjectButton() {
  const toolbar = document.querySelector('#view-board .board-toolbar');
  if (!toolbar) return;
  if (toolbar.querySelector('.board-add-project-btn')) return;
  const btn = document.createElement('button');
  btn.type = 'button';
  btn.className = 'btn btn-primary board-add-project-btn';
  btn.textContent = '+ Add Project';
  btn.addEventListener('click', () => showAddProjectModal());
  toolbar.appendChild(btn);
}

export function renderBoard(container) {
  // Mobile uses an entirely different vertical-list layout
  if (isMobileBoard()) {
    // Tear down any leftover desktop canvas DOM so re-renders are clean
    const oldWrapper = container.querySelector('.board-zoom-wrapper');
    if (oldWrapper) oldWrapper.remove();
    return renderBoardMobile(container);
  }

  // Tear down any leftover mobile DOM when returning to desktop layout
  const oldMobile = container.querySelector('.board-mobile-list');
  if (oldMobile) oldMobile.remove();

  let wrapper = container.querySelector('.board-zoom-wrapper');
  if (!wrapper) {
    wrapper = document.createElement('div');
    wrapper.className = 'board-zoom-wrapper';
    container.appendChild(wrapper);
  }
  wrapper.innerHTML = '';
  wrapper.style.transform = `scale(${boardZoom})`;
  wrapper.style.transformOrigin = '0 0';

  const allProjects = Store.getAllProjects().filter(p => !Store.isProjectArchived(p.id));
  const pinnedIds = Store.data.pinnedProjects || [];
  const projById = new Map(allProjects.map(p => [p.id, p]));
  const pinnedProjects = pinnedIds.map(id => projById.get(id)).filter(Boolean);
  const unpinnedProjects = allProjects.filter(p => !pinnedIds.includes(p.id));

  // Ensure the board toolbar has an "+ Add Project" button
  ensureBoardAddProjectButton();

  if (allProjects.length === 0) {
    const empty = document.createElement('div');
    empty.className = 'empty-state';
    const msg = document.createElement('div');
    msg.textContent = 'No projects yet';
    empty.appendChild(msg);
    const addBtn = document.createElement('button');
    addBtn.type = 'button';
    addBtn.className = 'btn btn-primary';
    addBtn.textContent = '+ Add Project';
    addBtn.style.marginTop = '12px';
    addBtn.addEventListener('click', () => showAddProjectModal());
    empty.appendChild(addBtn);
    wrapper.appendChild(empty);
    return;
  }

  const positions = [];

  // Pinned row: header label + horizontally aligned cards at a world offset
  // that the user can drag (persisted in Store.data.pinnedBoardOffset).
  if (pinnedProjects.length > 0) {
    const offset = Store.data.pinnedBoardOffset || { x: 2500, y: 2700 };
    const header = document.createElement('div');
    header.className = 'board-pinned-header';
    header.style.left = offset.x + 'px';
    header.style.top  = (offset.y - PIN_HEADER_H - 6) + 'px';
    header.style.width = (pinnedProjects.length * PIN_STEP - (PIN_STEP - 240)) + 'px';
    header.innerHTML = `${icon('pin')} PINNED`;
    wrapper.appendChild(header);

    pinnedProjects.forEach((proj, i) => {
      const x = offset.x + i * PIN_STEP;
      const y = offset.y;
      positions.push({ x, y });
      const el = createProjectCard(proj, { x, y, isPinned: true });
      wrapper.appendChild(el);
    });
  }

  // Unpinned: auto-position cards that have no saved position — start near the
  // center of the 6000x6000 wrapper so the board feels "centered" on first use
  let autoPx = snap(2900), autoPy = snap(2900);
  for (const proj of unpinnedProjects) {
    let x = proj.boardX;
    let y = proj.boardY;
    if (x == null || y == null) {
      x = autoPx;
      y = autoPy;
      autoPx += 264; // 11 * GRID
      if (autoPx > 3900) { autoPx = snap(2900); autoPy += 240; } // 240 = 10 * GRID
      Store.updateProjectBoardPosition(proj.id, { x, y });
    }
    positions.push({ x, y });
    const el = createProjectCard(proj, { x, y, isPinned: false });
    wrapper.appendChild(el);
  }

  // Center scroll once per session on the bounding box of all cards
  if (!boardCentered && positions.length > 0) {
    boardCentered = true;
    requestAnimationFrame(() => centerBoardOn(container, positions));
  }

  // Restore focus to the note input that was just created via Enter
  if (focusNoteIdAfterRender) {
    const id = focusNoteIdAfterRender;
    focusNoteIdAfterRender = null;
    requestAnimationFrame(() => {
      const input = document.querySelector(`.board-zoom-wrapper .note-preview-text[data-note-id="${id}"]`);
      if (input) { input.focus(); input.select(); autoResizeTextarea(input); }
    });
  }
}

// Other views that reuse createNoteRow (the project page) call this after
// rendering so Enter / Tab / Backspace keep focus on the right note.
export function focusPendingNote(root) {
  if (!focusNoteIdAfterRender) return;
  const id = focusNoteIdAfterRender;
  focusNoteIdAfterRender = null;
  requestAnimationFrame(() => {
    const input = root.querySelector(`.note-preview-text[data-note-id="${id}"]`);
    if (input) { input.focus(); input.select(); autoResizeTextarea(input); }
  });
}

export function addNoteAndFocus(projectId) {
  const n = Store.addProjectNote(projectId, { title: '', content: '' });
  if (n) focusNoteIdAfterRender = n.id;
  document.dispatchEvent(new Event('mareo:render'));
}

function autoResizeTextarea(el) {
  if (!el) return;
  el.style.height = 'auto';
  el.style.height = el.scrollHeight + 'px';
}

function centerBoardOn(canvas, positions) {
  if (!positions.length) return;
  const cardW = 240, cardH = 200; // approximate card size for centering math
  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
  for (const { x, y } of positions) {
    if (x < minX) minX = x;
    if (y < minY) minY = y;
    if (x + cardW > maxX) maxX = x + cardW;
    if (y + cardH > maxY) maxY = y + cardH;
  }
  const cx = (minX + maxX) / 2;
  const cy = (minY + maxY) / 2;
  canvas.scrollLeft = Math.max(0, cx * boardZoom - canvas.clientWidth / 2);
  canvas.scrollTop = Math.max(0, cy * boardZoom - canvas.clientHeight / 2);
}

// ============================================================
// Mobile board: vertical scroll list with search + collapsible cards
// ============================================================
function renderBoardMobile(container) {
  // Find or build the persistent root + sub-containers. We keep the search
  // input element across renders so the user's caret/focus survives typing.
  let root = container.querySelector('.board-mobile-list');
  let searchInput;
  let cardsContainer;

  if (!root) {
    root = document.createElement('div');
    root.className = 'board-mobile-list';

    const searchBar = document.createElement('div');
    searchBar.className = 'board-mobile-search-bar';

    searchInput = document.createElement('input');
    searchInput.type = 'text';
    searchInput.className = 'board-mobile-search';
    searchInput.placeholder = 'Search projects…';
    searchInput.value = mobileSearch;
    searchInput.addEventListener('input', (e) => {
      mobileSearch = e.target.value;
      renderBoardMobile(container);
    });
    searchBar.appendChild(searchInput);

    const clearBtn = document.createElement('button');
    clearBtn.className = 'board-mobile-search-clear';
    clearBtn.innerHTML = icon('close');
    clearBtn.title = 'Clear search';
    clearBtn.style.display = mobileSearch ? '' : 'none';
    clearBtn.addEventListener('click', () => {
      mobileSearch = '';
      searchInput.value = '';
      renderBoardMobile(container);
      searchInput.focus();
    });
    searchBar.appendChild(clearBtn);

    const addBtn = document.createElement('button');
    addBtn.type = 'button';
    addBtn.className = 'btn btn-primary board-mobile-add-project';
    addBtn.textContent = '+';
    addBtn.title = 'Add Project';
    addBtn.addEventListener('click', () => showAddProjectModal());
    searchBar.appendChild(addBtn);

    cardsContainer = document.createElement('div');
    cardsContainer.className = 'board-mobile-cards';

    root.appendChild(searchBar);
    root.appendChild(cardsContainer);
    container.appendChild(root);
  } else {
    searchInput = root.querySelector('.board-mobile-search');
    cardsContainer = root.querySelector('.board-mobile-cards');
    cardsContainer.innerHTML = '';
    const clearBtn = root.querySelector('.board-mobile-search-clear');
    if (clearBtn) clearBtn.style.display = mobileSearch ? '' : 'none';
  }

  // Build the same pinned/unpinned split as the desktop board
  const allProjects = Store.getAllProjects().filter(p => !Store.isProjectArchived(p.id));
  const pinnedIds = Store.data.pinnedProjects || [];
  const projById = new Map(allProjects.map(p => [p.id, p]));
  const pinnedProjects = pinnedIds.map(id => projById.get(id)).filter(Boolean);
  const unpinnedProjects = allProjects.filter(p => !pinnedIds.includes(p.id));

  const q = mobileSearch.trim().toLowerCase();
  const matches = (p) => !q || (p.name || '').toLowerCase().includes(q);
  const pinnedFiltered = pinnedProjects.filter(matches);
  const unpinnedFiltered = unpinnedProjects.filter(matches);

  if (allProjects.length === 0) {
    const empty = document.createElement('div');
    empty.className = 'board-mobile-empty';
    const msg = document.createElement('div');
    msg.textContent = 'No projects yet';
    empty.appendChild(msg);
    const emptyAddBtn = document.createElement('button');
    emptyAddBtn.type = 'button';
    emptyAddBtn.className = 'btn btn-primary';
    emptyAddBtn.textContent = '+ Add Project';
    emptyAddBtn.style.marginTop = '12px';
    emptyAddBtn.addEventListener('click', () => showAddProjectModal());
    empty.appendChild(emptyAddBtn);
    cardsContainer.appendChild(empty);
  } else if (pinnedFiltered.length === 0 && unpinnedFiltered.length === 0) {
    const empty = document.createElement('div');
    empty.className = 'board-mobile-empty';
    empty.textContent = 'No projects match your search';
    cardsContainer.appendChild(empty);
  } else {
    if (pinnedFiltered.length > 0) {
      const label = document.createElement('div');
      label.className = 'board-mobile-section';
      label.innerHTML = `${icon('pin')} PINNED`;
      cardsContainer.appendChild(label);
      for (const proj of pinnedFiltered) {
        cardsContainer.appendChild(createMobileProjectCard(proj));
      }
    }
    if (unpinnedFiltered.length > 0) {
      const label = document.createElement('div');
      label.className = 'board-mobile-section';
      label.textContent = 'PROJECTS';
      cardsContainer.appendChild(label);
      for (const proj of unpinnedFiltered) {
        cardsContainer.appendChild(createMobileProjectCard(proj));
      }
    }
  }

  // Restore focus to the note input that was just created via Enter
  if (focusNoteIdAfterRender) {
    const id = focusNoteIdAfterRender;
    focusNoteIdAfterRender = null;
    requestAnimationFrame(() => {
      const input = container.querySelector(`.board-mobile-list .note-preview-text[data-note-id="${id}"]`);
      if (input) { input.focus(); input.select(); autoResizeTextarea(input); }
    });
  }
}

// Pointer-based reorder for pinned project cards on mobile.
// Grabs the grip, follows finger via transform, swaps in pinnedProjects on drop.
// Only active when search is inactive (filtered list would misalign splice).
function attachMobilePinnedReorder(card, grip, projectId) {
  let state = null;

  const onDown = (e) => {
    e.stopPropagation();
    if (mobileSearch) return;
    const parent = card.parentElement;
    if (!parent) return;
    const siblings = Array.from(parent.querySelectorAll('.board-mobile-card-pinned'));
    if (siblings.length < 2) return;

    const order = (Store.data.pinnedProjects || []).slice();
    const selfIdx = order.indexOf(projectId);
    if (selfIdx < 0) return;

    e.preventDefault();
    state = {
      pointerId: e.pointerId,
      startY: e.clientY,
      rects: siblings.map(el => el.getBoundingClientRect()),
      order,
      selfIdx,
      targetIdx: selfIdx,
    };
    card.classList.add('mobile-pinned-dragging');
    grip.setPointerCapture(e.pointerId);
  };

  const onMove = (e) => {
    if (!state || e.pointerId !== state.pointerId) return;
    e.preventDefault();
    const dy = e.clientY - state.startY;
    card.style.transform = `translateY(${dy}px)`;

    // Insertion index: first sibling whose midpoint the cursor hasn't passed.
    let target = state.rects.length;
    for (let i = 0; i < state.rects.length; i++) {
      const r = state.rects[i];
      if (e.clientY < r.top + r.height / 2) { target = i; break; }
    }
    state.targetIdx = target;
  };

  const onUp = (e) => {
    if (!state || e.pointerId !== state.pointerId) return;
    card.classList.remove('mobile-pinned-dragging');
    card.style.transform = '';

    let target = state.targetIdx;
    if (target > state.selfIdx) target--; // compensate for self-removal shift
    if (target !== state.selfIdx) {
      const newOrder = state.order.slice();
      newOrder.splice(state.selfIdx, 1);
      newOrder.splice(target, 0, projectId);
      Store.reorderPinnedProjects(newOrder);
      document.dispatchEvent(new Event('mareo:render'));
    }
    state = null;
  };

  const onCancel = () => {
    if (!state) return;
    card.classList.remove('mobile-pinned-dragging');
    card.style.transform = '';
    state = null;
  };

  grip.addEventListener('pointerdown', onDown);
  grip.addEventListener('pointermove', onMove);
  grip.addEventListener('pointerup', onUp);
  grip.addEventListener('pointercancel', onCancel);
}

function createMobileProjectCard(proj) {
  const minimized = !!proj.boardMinimized;
  const isPinnedMobile = Store.isProjectPinned(proj.id);
  const isViewer = proj._role === 'viewer';
  const isShared = !!proj._shared;
  const card = document.createElement('div');
  card.className = 'board-mobile-card'
    + (minimized ? ' minimized' : '')
    + (isPinnedMobile ? ' board-mobile-card-pinned' : '')
    + (isViewer ? ' viewer-mode' : '')
    + (isShared ? ' shared' : '')
    + (Store.isProjectInToday(proj.id) ? '' : ' today-off');
  card.dataset.projectId = proj.id;
  card.style.borderLeftColor = proj.color;
  card.style.setProperty('--proj-color', proj.color);

  card.addEventListener('contextmenu', (e) => {
    e.preventDefault();
    openContextMenu(e.clientX, e.clientY, [{
      label: 'Archive',
      onClick: () => {
        Store.archiveProject(proj.id);
        document.dispatchEvent(new Event('mareo:render'));
      }
    }]);
  });

  const header = document.createElement('div');
  header.className = 'board-mobile-card-header';

  // Pinned cards get a drag grip at the left for reorder via pointer events.
  let gripBtn = null;
  if (isPinnedMobile) {
    gripBtn = document.createElement('button');
    gripBtn.type = 'button';
    gripBtn.className = 'board-mobile-card-grip';
    gripBtn.title = 'Drag to reorder';
    gripBtn.innerHTML = icon('drag-handle');
    attachMobilePinnedReorder(card, gripBtn, proj.id);
  }

  const titleBtn = document.createElement('button');
  titleBtn.type = 'button';
  titleBtn.className = 'board-mobile-card-title-btn';

  const title = document.createElement('span');
  title.className = 'board-mobile-card-title';
  title.textContent = proj.name;

  const chevron = document.createElement('span');
  chevron.className = 'board-card-chevron';
  chevron.innerHTML = minimized ? icon('chevron-right') : icon('chevron-down');

  titleBtn.appendChild(title);
  titleBtn.appendChild(chevron);
  titleBtn.addEventListener('click', (e) => {
    e.stopPropagation();
    Store.updateProjectBoardPosition(proj.id, { minimized: !minimized });
    document.dispatchEvent(new Event('mareo:render'));
  });

  const pinBtn = document.createElement('button');
  pinBtn.type = 'button';
  pinBtn.className = 'btn-icon project-pin-btn board-card-pin-btn' + (isPinnedMobile ? ' pinned' : '');
  pinBtn.title = isPinnedMobile ? 'Unpin' : 'Pin to top';
  pinBtn.innerHTML = icon('pin');
  pinBtn.addEventListener('click', (e) => {
    e.stopPropagation();
    if (isPinnedMobile) Store.unpinProject(proj.id);
    else Store.pinProject(proj.id);
    document.dispatchEvent(new Event('mareo:render'));
  });

  const inTodayMobile = Store.isProjectInToday(proj.id);
  const todayBtn = document.createElement('button');
  todayBtn.type = 'button';
  todayBtn.className = 'today-dot project-today-btn' + (inTodayMobile ? ' active' : '');
  todayBtn.title = inTodayMobile ? 'Hide from Today list' : 'Show in Today list';
  todayBtn.innerHTML = icon('dot');
  todayBtn.addEventListener('click', (e) => {
    e.stopPropagation();
    Store.toggleProjectInToday(proj.id);
    document.dispatchEvent(new Event('mareo:render'));
  });

  const linksBtn = document.createElement('button');
  linksBtn.type = 'button';
  linksBtn.className = 'btn-icon board-card-links-btn';
  linksBtn.title = 'Links';
  linksBtn.innerHTML = icon('link');
  linksBtn.addEventListener('click', (e) => {
    e.stopPropagation();
    showProjectLinksDropdown(e, proj);
  });

  if (gripBtn) header.appendChild(gripBtn);
  header.appendChild(titleBtn);
  header.appendChild(pinBtn);
  header.appendChild(todayBtn);
  header.appendChild(linksBtn);
  card.appendChild(header);

  if (minimized) return card;

  const body = document.createElement('div');
  body.className = 'board-card-body';

  const notes = proj.projectNotes || [];
  if (notes.length === 0) {
    const placeholder = document.createElement('div');
    placeholder.className = 'board-card-empty-notes';
    placeholder.textContent = 'no notes yet';
    body.appendChild(placeholder);
  }
  appendNoteRows(body, proj, notes);
  // Note: intentionally NOT calling attachNoteReorderDnD on mobile — drag-drop
  // fights touch scroll, and we've hidden the grip handle in CSS.

  const addBtn = document.createElement('div');
  addBtn.className = 'note-preview-add board-card-add-note';
  addBtn.textContent = '+ Note';
  addBtn.addEventListener('click', (e) => {
    e.stopPropagation();
    const n = Store.addProjectNote(proj.id, { title: '', content: '' });
    if (n) focusNoteIdAfterRender = n.id;
    document.dispatchEvent(new Event('mareo:render'));
  });
  body.appendChild(addBtn);

  card.appendChild(body);
  return card;
}

function createProjectCard(proj, { x, y, isPinned = false } = {}) {
  const minimized = !!proj.boardMinimized;
  const isSelected = selectedIds.has(proj.id);
  const isViewer = proj._role === 'viewer';
  const isShared = !!proj._shared;
  const el = document.createElement('div');
  el.className = 'board-card board-project-card'
    + (minimized ? ' minimized' : '')
    + (isSelected ? ' selected' : '')
    + (isPinned ? ' board-card-pinned' : '')
    + (isViewer ? ' viewer-mode' : '')
    + (isShared ? ' shared' : '')
    + (Store.isProjectInToday(proj.id) ? '' : ' today-off');
  el.dataset.projectId = proj.id;
  el.style.left = x + 'px';
  el.style.top = y + 'px';
  el.style.width = '240px';
  el.style.borderLeft = `3px solid ${proj.color}`;
  el.style.setProperty('--proj-color', proj.color);

  el.addEventListener('contextmenu', (e) => {
    e.preventDefault();
    openContextMenu(e.clientX, e.clientY, [{
      label: 'Archive',
      onClick: () => {
        Store.archiveProject(proj.id);
        document.dispatchEvent(new Event('mareo:render'));
      }
    }]);
  });

  // --- Header (drag handle + click to toggle minimize) ---
  const header = document.createElement('div');
  header.className = 'board-card-header';

  const title = document.createElement('div');
  title.className = 'board-card-title';
  title.textContent = proj.name;

  const isPinnedState = Store.isProjectPinned(proj.id);
  const pinBtn = document.createElement('button');
  pinBtn.type = 'button';
  pinBtn.className = 'btn-icon project-pin-btn board-card-pin-btn' + (isPinnedState ? ' pinned' : '');
  pinBtn.title = isPinnedState ? 'Unpin' : 'Pin to top';
  pinBtn.innerHTML = icon('pin');
  pinBtn.addEventListener('pointerdown', (ev) => ev.stopPropagation());
  pinBtn.addEventListener('click', (ev) => {
    ev.stopPropagation();
    if (isPinnedState) Store.unpinProject(proj.id);
    else Store.pinProject(proj.id);
    document.dispatchEvent(new Event('mareo:render'));
  });

  const inToday = Store.isProjectInToday(proj.id);
  const todayBtn = document.createElement('button');
  todayBtn.type = 'button';
  todayBtn.className = 'today-dot project-today-btn' + (inToday ? ' active' : '');
  todayBtn.title = inToday ? 'Hide from Today list' : 'Show in Today list';
  todayBtn.innerHTML = icon('dot');
  todayBtn.addEventListener('pointerdown', (ev) => ev.stopPropagation());
  todayBtn.addEventListener('click', (ev) => {
    ev.stopPropagation();
    Store.toggleProjectInToday(proj.id);
    document.dispatchEvent(new Event('mareo:render'));
  });

  const linksBtn = document.createElement('button');
  linksBtn.type = 'button';
  linksBtn.className = 'btn-icon board-card-links-btn';
  linksBtn.title = 'Links';
  linksBtn.innerHTML = icon('link');
  linksBtn.addEventListener('pointerdown', (ev) => ev.stopPropagation());
  linksBtn.addEventListener('click', (ev) => {
    ev.stopPropagation();
    showProjectLinksDropdown(ev, proj);
  });

  const chevron = document.createElement('span');
  chevron.className = 'board-card-chevron';
  chevron.innerHTML = minimized ? icon('chevron-right') : icon('chevron-down');

  header.appendChild(title);
  header.appendChild(pinBtn);
  header.appendChild(todayBtn);
  header.appendChild(linksBtn);
  header.appendChild(chevron);
  el.appendChild(header);

  // Pointerdown on header: start drag candidate, handle selection
  header.addEventListener('pointerdown', (e) => {
    if (e.button !== 0) return;
    e.stopPropagation();

    // Pinned cards: grabbing one starts a group drag of the ENTIRE pinned
    // row (all pinned cards + the 📌 header label). A plain click (no
    // movement) still toggles minimize on this card only. While dragging,
    // crossing a neighbor's slot midpoint reorders the pinned array live.
    if (isPinned) {
      const wrapperEl = document.querySelector('.board-zoom-wrapper');
      const pinnedCards = wrapperEl?.querySelectorAll('.board-card-pinned') || [];
      const headerEl = wrapperEl?.querySelector('.board-pinned-header');
      const pinnedOrder = (Store.data.pinnedProjects || []).slice();
      const groupEls = [];
      for (const cardEl of pinnedCards) {
        const id = cardEl.dataset.projectId;
        groupEls.push({
          id,
          el: cardEl,
          startLeft: parseInt(cardEl.style.left) || 0,
          startTop: parseInt(cardEl.style.top) || 0,
          slotIdx: pinnedOrder.indexOf(id),
        });
      }
      let headerEntry = null;
      if (headerEl) {
        headerEntry = {
          id: '__pinned_header__',
          el: headerEl,
          startLeft: parseInt(headerEl.style.left) || 0,
          startTop: parseInt(headerEl.style.top) || 0,
        };
        groupEls.push(headerEntry);
      }
      dragState = {
        primaryId: proj.id,
        group: groupEls,
        startClientX: e.clientX,
        startClientY: e.clientY,
        moved: false,
        pointerId: e.pointerId,
        isPinnedGroup: true,
        currentOrder: pinnedOrder,
        headerAnchor: headerEntry,
      };
      pendingClick = { projectId: proj.id, minimized };
      header.setPointerCapture(e.pointerId);
      return;
    }

    // Shift+click → toggle this card in the selection, no drag, no minimize
    if (e.shiftKey) {
      if (selectedIds.has(proj.id)) selectedIds.delete(proj.id);
      else selectedIds.add(proj.id);
      document.dispatchEvent(new Event('mareo:render'));
      return;
    }

    // If clicking a card not in selection, replace selection with just this one.
    // If clicking a card already in a multi-selection, keep the selection (so we can drag the group).
    if (!selectedIds.has(proj.id)) {
      selectedIds.clear();
      selectedIds.add(proj.id);
      document.querySelectorAll('.board-project-card.selected').forEach(c => c.classList.remove('selected'));
      el.classList.add('selected');
    }

    const wrapper = document.querySelector('.board-zoom-wrapper');
    const groupEls = [];
    for (const id of selectedIds) {
      const cardEl = wrapper?.querySelector(`.board-project-card[data-project-id="${id}"]`);
      if (cardEl && !cardEl.classList.contains('board-card-pinned')) {
        groupEls.push({
          id,
          el: cardEl,
          startLeft: parseInt(cardEl.style.left) || 0,
          startTop: parseInt(cardEl.style.top) || 0,
        });
      }
    }

    dragState = {
      primaryId: proj.id,
      group: groupEls,
      startClientX: e.clientX,
      startClientY: e.clientY,
      moved: false,
      pointerId: e.pointerId,
    };
    pendingClick = { projectId: proj.id, minimized };
    header.setPointerCapture(e.pointerId);
  });

  if (minimized) return el;

  // --- Body: project notes (checklist) ---
  const body = document.createElement('div');
  body.className = 'board-card-body';

  const notes = proj.projectNotes || [];
  if (notes.length === 0) {
    const placeholder = document.createElement('div');
    placeholder.className = 'board-card-empty-notes';
    placeholder.textContent = 'no notes yet';
    body.appendChild(placeholder);
  }
  appendNoteRows(body, proj, notes);

  // Wire up drag-drop reorder on the body
  attachNoteReorderDnD(body, proj);

  const addBtn = document.createElement('div');
  addBtn.className = 'note-preview-add board-card-add-note';
  addBtn.textContent = '+ Note';
  addBtn.addEventListener('click', (e) => {
    e.stopPropagation();
    const n = Store.addProjectNote(proj.id, { title: '', content: '' });
    if (n) focusNoteIdAfterRender = n.id;
    document.dispatchEvent(new Event('mareo:render'));
  });
  body.appendChild(addBtn);

  el.appendChild(body);
  return el;
}

// Notes rows, with the hub's priority tasks (hubMain, see hub-tasks.js) in
// their own group on top and the rest below a divider.
export function appendNoteRows(body, proj, notes, decorate = (row) => row) {
  const main = notes.filter(n => n.hubMain);
  const rest = notes.filter(n => !n.hubMain);
  const label = (text, cls) => {
    const el = document.createElement('div');
    el.className = 'note-group-label ' + cls;
    el.textContent = text;
    body.appendChild(el);
  };
  if (main.length) label('Prioridad · hub', 'is-main');
  for (const note of main) body.appendChild(decorate(createNoteRow(proj, note)));
  if (main.length && rest.length) label('Otras', 'is-rest');
  for (const note of rest) body.appendChild(decorate(createNoteRow(proj, note)));
}

export function createNoteRow(proj, note) {
  const depth = Math.min(1, Math.max(0, note.depth || 0));
  const row = document.createElement('div');
  row.className = 'note-preview-item board-note-row'
    + (note.done ? ' done' : '')
    + (depth > 0 ? ' indented' : '')
    + (note.hubId ? ' hub-linked' : '')
    + (note.hubMain ? ' hub-main' : '');
  row.dataset.noteId = note.id;
  row.dataset.depth = String(depth);
  row.draggable = true;

  const grip = document.createElement('span');
  grip.className = 'note-drag-grip';
  grip.innerHTML = icon('drag-handle');
  grip.addEventListener('pointerdown', (e) => e.stopPropagation());

  const checkbox = document.createElement('input');
  checkbox.type = 'checkbox';
  checkbox.className = 'note-preview-check';
  checkbox.checked = !!note.done;
  checkbox.addEventListener('change', (e) => {
    e.stopPropagation();
    Store.updateProjectNote(proj.id, note.id, { done: checkbox.checked });
    document.dispatchEvent(new Event('mareo:render'));
  });

  const textInput = document.createElement('textarea');
  textInput.rows = 1;
  textInput.className = 'note-preview-text';
  textInput.value = note.title || note.content || '';
  textInput.placeholder = 'Note...';
  if (note.hubId) row.title = 'Synced with the production hub (Tareas)';
  textInput.dataset.noteId = note.id;
  textInput.addEventListener('change', () => {
    Store.updateProjectNote(proj.id, note.id, { title: textInput.value });
  });
  textInput.addEventListener('input', () => autoResizeTextarea(textInput));
  // Disable row dragging while typing
  textInput.addEventListener('focus', () => { row.draggable = false; });
  textInput.addEventListener('blur',  () => { row.draggable = true;  });
  textInput.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault();
      Store.updateProjectNote(proj.id, note.id, { title: textInput.value });
      const newNote = Store.addProjectNoteAfter(proj.id, note.id, { title: '', content: '' });
      if (newNote) focusNoteIdAfterRender = newNote.id;
      document.dispatchEvent(new Event('mareo:render'));
    } else if (e.key === 'Tab') {
      e.preventDefault();
      Store.updateProjectNote(proj.id, note.id, { title: textInput.value });
      if (e.shiftKey) Store.outdentProjectNote(proj.id, note.id);
      else            Store.indentProjectNote(proj.id, note.id);
      focusNoteIdAfterRender = note.id;
      document.dispatchEvent(new Event('mareo:render'));
    } else if (e.key === 'Backspace' && textInput.value === '') {
      // Backspace on an empty note: remove it, focus the previous note
      e.preventDefault();
      const notes = proj.projectNotes || [];
      const idx = notes.findIndex(n => n.id === note.id);
      const prev = idx > 0 ? notes[idx - 1] : null;
      Store.removeProjectNote(proj.id, note.id);
      if (prev) focusNoteIdAfterRender = prev.id;
      document.dispatchEvent(new Event('mareo:render'));
    }
  });
  // Block card drag from text input
  textInput.addEventListener('pointerdown', (e) => e.stopPropagation());

  const todayDot = document.createElement('button');
  todayDot.className = 'today-dot' + (note.today ? ' active' : '');
  todayDot.title = note.today ? 'Remove from Today' : 'Add to Today';
  todayDot.innerHTML = icon('dot');
  todayDot.addEventListener('click', (e) => {
    e.stopPropagation();
    Store.toggleTodayNote(proj.id, note.id);
    document.dispatchEvent(new Event('mareo:render'));
  });

  const delBtn = document.createElement('button');
  delBtn.className = 'btn-icon note-preview-delete';
  delBtn.innerHTML = icon('close');
  delBtn.addEventListener('click', (e) => {
    e.stopPropagation();
    Store.removeProjectNote(proj.id, note.id);
    document.dispatchEvent(new Event('mareo:render'));
  });

  row.appendChild(grip);
  row.appendChild(checkbox);
  row.appendChild(textInput);
  row.appendChild(todayDot);
  row.appendChild(delBtn);
  // Resize once attached so existing long text fits without scrolling
  requestAnimationFrame(() => autoResizeTextarea(textInput));
  return row;
}

export function attachNoteReorderDnD(body, proj) {
  let dragNoteId = null;
  body.addEventListener('dragstart', (e) => {
    const item = e.target.closest('.board-note-row');
    if (!item) return;
    dragNoteId = item.dataset.noteId;
    item.classList.add('dragging');
    // Allow drop
    if (e.dataTransfer) { e.dataTransfer.effectAllowed = 'move'; }
    e.stopPropagation();
  });
  body.addEventListener('dragend', (e) => {
    const item = e.target.closest('.board-note-row');
    if (item) item.classList.remove('dragging');
    body.querySelectorAll('.board-note-row').forEach(n => n.classList.remove('drag-over'));
    dragNoteId = null;
  });
  body.addEventListener('dragover', (e) => {
    const item = e.target.closest('.board-note-row');
    if (!item || item.dataset.noteId === dragNoteId) return;
    e.preventDefault();
    e.stopPropagation();
    body.querySelectorAll('.board-note-row').forEach(n => n.classList.remove('drag-over'));
    item.classList.add('drag-over');
  });
  body.addEventListener('drop', (e) => {
    e.preventDefault();
    e.stopPropagation();
    const item = e.target.closest('.board-note-row');
    if (!item || !dragNoteId || item.dataset.noteId === dragNoteId) return;
    const allNotes = proj.projectNotes || [];
    const fromIdx = allNotes.findIndex(n => n.id === dragNoteId);
    const toIdx   = allNotes.findIndex(n => n.id === item.dataset.noteId);
    if (fromIdx < 0 || toIdx < 0) return;
    const [moved] = allNotes.splice(fromIdx, 1);
    allNotes.splice(toIdx, 0, moved);
    Store.save();
    document.dispatchEvent(new Event('mareo:render'));
  });
}

export function initBoardDrag() {
  document.addEventListener('pointermove', (e) => {
    if (!dragState) return;
    const dx = (e.clientX - dragState.startClientX) / boardZoom;
    const dy = (e.clientY - dragState.startClientY) / boardZoom;

    if (!dragState.moved) {
      const rawDx = e.clientX - dragState.startClientX;
      const rawDy = e.clientY - dragState.startClientY;
      if (Math.hypot(rawDx, rawDy) < CLICK_DRAG_THRESHOLD) return;
      dragState.moved = true;
      pendingClick = null; // movement past threshold = it's a drag, not a click
      for (const g of dragState.group) g.el.classList.add('dragging');
    }

    for (const g of dragState.group) {
      const nx = Math.max(0, snap(g.startLeft + dx));
      const ny = Math.max(0, snap(g.startTop + dy));
      g.el.style.left = nx + 'px';
      g.el.style.top = ny + 'px';
    }

    // Live reorder within a pinned group: if the cursor is over a different
    // slot than the primary card currently occupies, swap the primary into
    // that slot and re-base the non-primary cards so they slide to fill.
    if (dragState.isPinnedGroup && dragState.headerAnchor) {
      const wrapperEl = document.querySelector('.board-zoom-wrapper');
      if (!wrapperEl) return;
      const wrapperRect = wrapperEl.getBoundingClientRect();
      const cursorWX = (e.clientX - wrapperRect.left) / boardZoom;
      const rowOriginX = parseInt(dragState.headerAnchor.el.style.left) || 0;
      const N = dragState.currentOrder.length;
      const rawSlot = Math.floor((cursorWX - rowOriginX) / PIN_STEP);
      const targetSlot = Math.max(0, Math.min(N - 1, rawSlot));

      const primary = dragState.group.find(g => g.id === dragState.primaryId);
      if (primary && targetSlot !== primary.slotIdx) {
        const newOrder = dragState.currentOrder.slice();
        newOrder.splice(newOrder.indexOf(dragState.primaryId), 1);
        newOrder.splice(targetSlot, 0, dragState.primaryId);
        dragState.currentOrder = newOrder;

        for (const g of dragState.group) {
          if (g.id === '__pinned_header__') continue;
          const newSlot = newOrder.indexOf(g.id);
          if (newSlot === g.slotIdx) continue;
          g.slotIdx = newSlot;
          if (g.id === dragState.primaryId) continue;
          // Re-base startLeft so this card's live position (startLeft + dx)
          // reflects its new slot. Header's startLeft is the stable origin.
          g.startLeft = dragState.headerAnchor.startLeft + newSlot * PIN_STEP;
          const nx = Math.max(0, snap(g.startLeft + dx));
          g.el.style.left = nx + 'px';
        }
      }
    }
  });

  document.addEventListener('pointerup', (e) => {
    if (!dragState) return;
    if (dragState.moved) {
      if (dragState.isPinnedGroup) {
        // Use the header label as stable anchor — its startLeft never gets
        // re-based by live reorders, unlike group[0] whose slot may change.
        const anchor = dragState.headerAnchor || dragState.group[0];
        if (anchor) {
          const dx = (parseInt(anchor.el.style.left) || 0) - anchor.startLeft;
          const dy = (parseInt(anchor.el.style.top)  || 0) - anchor.startTop;
          const old = Store.data.pinnedBoardOffset || { x: 2500, y: 2700 };
          Store.updatePinnedBoardOffset(old.x + dx, old.y + dy);
        }
        // Commit any live reorder that happened during the drag.
        if (dragState.currentOrder) {
          const before = (Store.data.pinnedProjects || []).join(',');
          const after = dragState.currentOrder.join(',');
          if (before !== after) {
            Store.reorderPinnedProjects(dragState.currentOrder);
          }
        }
        for (const g of dragState.group) g.el.classList.remove('dragging');
        // Re-render so the primary card snaps to its new slot position
        // (during the drag it was cursor-tracked off-slot).
        document.dispatchEvent(new Event('mareo:render'));
      } else {
        for (const g of dragState.group) {
          const x = parseInt(g.el.style.left);
          const y = parseInt(g.el.style.top);
          Store.updateProjectBoardPosition(g.id, { x, y });
          g.el.classList.remove('dragging');
        }
      }
    } else if (pendingClick) {
      Store.updateProjectBoardPosition(pendingClick.projectId, { minimized: !pendingClick.minimized });
      pendingClick = null;
      document.dispatchEvent(new Event('mareo:render'));
    }
    dragState = null;
  });
}

export function initBoardSelection() {
  const canvas = document.getElementById('board-canvas');
  if (!canvas) return;

  canvas.addEventListener('pointerdown', (e) => {
    if (isMobileBoard()) return;
    if (e.button !== 0) return;
    if (e.target.closest('.board-project-card')) return;
    const wrapper = canvas.querySelector('.board-zoom-wrapper');
    if (!wrapper) return;

    const canvasRect = canvas.getBoundingClientRect();
    const startWX = (e.clientX - canvasRect.left + canvas.scrollLeft) / boardZoom;
    const startWY = (e.clientY - canvasRect.top + canvas.scrollTop) / boardZoom;

    const box = document.createElement('div');
    box.className = 'board-marquee';
    box.style.left = startWX + 'px';
    box.style.top = startWY + 'px';
    wrapper.appendChild(box);

    marqueeState = { startWX, startWY, box, additive: e.shiftKey, moved: false };
  });

  document.addEventListener('pointermove', (e) => {
    if (!marqueeState) return;
    const canvasRect = canvas.getBoundingClientRect();
    const wx = (e.clientX - canvasRect.left + canvas.scrollLeft) / boardZoom;
    const wy = (e.clientY - canvasRect.top + canvas.scrollTop) / boardZoom;
    const x = Math.min(wx, marqueeState.startWX);
    const y = Math.min(wy, marqueeState.startWY);
    const w = Math.abs(wx - marqueeState.startWX);
    const h = Math.abs(wy - marqueeState.startWY);
    marqueeState.box.style.left = x + 'px';
    marqueeState.box.style.top = y + 'px';
    marqueeState.box.style.width = w + 'px';
    marqueeState.box.style.height = h + 'px';
    marqueeState.lastBox = { x, y, w, h };
    if (w > 2 || h > 2) marqueeState.moved = true;
  });

  document.addEventListener('pointerup', () => {
    if (!marqueeState) return;
    const { lastBox, additive, moved, box } = marqueeState;

    if (!moved) {
      if (!additive && selectedIds.size > 0) {
        selectedIds.clear();
        document.dispatchEvent(new Event('mareo:render'));
      }
    } else if (lastBox) {
      if (!additive) selectedIds.clear();
      const cards = document.querySelectorAll('.board-zoom-wrapper .board-project-card');
      for (const card of cards) {
        if (card.classList.contains('board-card-pinned')) continue;
        const cx = parseInt(card.style.left) || 0;
        const cy = parseInt(card.style.top) || 0;
        const cw = card.offsetWidth;
        const ch = card.offsetHeight;
        const intersects = !(
          cx + cw < lastBox.x ||
          cx > lastBox.x + lastBox.w ||
          cy + ch < lastBox.y ||
          cy > lastBox.y + lastBox.h
        );
        if (intersects) selectedIds.add(card.dataset.projectId);
      }
      document.dispatchEvent(new Event('mareo:render'));
    }

    box.remove();
    marqueeState = null;
  });
}

export function initBoardZoom() {
  const canvas = document.getElementById('board-canvas');
  if (!canvas) return;

  canvas.addEventListener('wheel', (e) => {
    if (isMobileBoard()) return;
    if (!canvas.closest('.view-container.active')) return;

    // Distinguish mouse wheel from trackpad two-finger swipe so each gets
    // its conventional behavior on an infinite canvas:
    //   - Mouse wheel (no modifier)  → zoom    (canonical CAD/Figma UX)
    //   - Mouse Ctrl+wheel           → zoom
    //   - Trackpad pinch             → zoom    (browser sets ctrlKey)
    //   - Trackpad two-finger swipe  → pan     (default scroll passes through)
    //
    // Heuristic: trackpad swipes arrive in pixel mode with fine-grained
    // values and often a non-zero deltaX. Mouse wheels arrive either in
    // line/page mode (Firefox), or in pixel mode with a coarse step
    // (>= 50px) and no horizontal component.
    const isMouseWheel =
      e.deltaMode !== 0 ||
      (e.deltaX === 0 && Math.abs(e.deltaY) >= 50);

    if (!e.ctrlKey && !e.metaKey && !isMouseWheel) return;

    e.preventDefault();

    const wrapper = canvas.querySelector('.board-zoom-wrapper');
    if (!wrapper) return;

    const rect = canvas.getBoundingClientRect();
    const mouseX = e.clientX - rect.left;
    const mouseY = e.clientY - rect.top;

    const worldX = (canvas.scrollLeft + mouseX) / boardZoom;
    const worldY = (canvas.scrollTop + mouseY) / boardZoom;

    const factor = e.deltaY > 0 ? 0.92 : 1.08;
    const newZoom = Math.max(0.2, Math.min(3, boardZoom * factor));
    if (newZoom === boardZoom) return;
    boardZoom = newZoom;

    wrapper.style.transform = `scale(${boardZoom})`;

    canvas.scrollLeft = worldX * boardZoom - mouseX;
    canvas.scrollTop = worldY * boardZoom - mouseY;

    const indicator = document.getElementById('board-zoom-level');
    if (indicator) indicator.textContent = Math.round(boardZoom * 100) + '%';
  }, { passive: false });
}
