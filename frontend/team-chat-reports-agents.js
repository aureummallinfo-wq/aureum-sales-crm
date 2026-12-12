// Goals 6–8 runtime screens: Team Chat, Reports, and Agents.

state.chat = state.chat || { loading: false, error: '', channels: [], direct: [], messages: [] };
state.reports = state.reports || { loading: false, error: '', summary: null, agents: [] };
state.agents = state.agents || { loading: false, error: '', items: [] };
const isSalesManagerScopeRole = role => ['SALES_MANAGER', 'PROJECT_MANAGER'].includes(String(role || '').toUpperCase());

function renderAgentForm() { const canCreateManager = state.role === 'SUPER_ADMIN'; const staffRoles = canCreateManager ? '<option value="hr">HR</option><option value="project_manager">Project Manager</option>' : ''; return `<div class="drawer-backdrop" data-close-drawer></div><aside class="drawer"><div class="drawer-header"><div><div class="eyebrow">Workspace people</div><h2>Add user</h2></div><button class="drawer-close" data-close-drawer>${icons.close}</button></div><form id="add-agent-form"><div class="drawer-section"><div class="form-field"><label>Full name</label><input name="full_name" required /></div><div class="form-field"><label>Email</label><input name="email" type="email" required /></div><div class="form-field"><label>Phone</label><input name="phone" /></div><div class="form-field"><label>Role</label><select name="role">${canCreateManager ? '<option value="sales_manager">Sales Manager</option>' : ''}<option value="sales_agent">Sales Executive</option>${staffRoles}</select></div><div class="form-field"><label>Team</label><select name="team_id"><option value="">Unassigned</option><option value="team_a">Sales Team A</option></select></div><div class="form-field"><label>Temporary password</label><input name="password" type="password" required value="Aureum123!" /></div></div><div class="drawer-section"><button class="btn btn-gold" type="submit">Create user</button></div></form></aside>`; }

async function openAgent(id) { state.drawer = 'agent'; state.agentDetail = null; state.agentTab = 'overview'; render(); try { const [detail, leads, followups, customers, activity] = await Promise.all(['', 'leads', 'follow-ups', 'customers', 'activity'].map(tab => apiFetch(`/api/agents/${id}${tab ? `/${tab}` : ''}`))); state.agentDetail = { data: detail.data, leads: leads.data, followups: followups.data, customers: customers.data, activity: activity.data }; } catch (error) { state.agentDetail = { error: error.message }; } render(); }

function renderAgentDrawer() { const detail = state.agentDetail; if (!detail) return `<div class="drawer-backdrop" data-close-drawer></div><aside class="drawer"><div class="drawer-header"><h2>Loading user…</h2><button class="drawer-close" data-close-drawer>${icons.close}</button></div>${AureumUI.render.loading('Loading user profile')}</aside>`; if (detail.error) return `<div class="drawer-backdrop" data-close-drawer></div><aside class="drawer"><div class="drawer-header"><h2>Access denied</h2><button class="drawer-close" data-close-drawer>${icons.close}</button></div>${AureumUI.render.error('Unable to load user', detail.error)}</aside>`; const a = detail.data; const tab = state.agentTab; const body = tab === 'leads' ? detail.leads.map(item => `<div class="source-row"><b>${item.full_name}</b><span>${badge(item.status)}</span></div>`).join('') : tab === 'follow-ups' ? detail.followups.map(item => `<div class="source-row"><b>${item.customer}</b><span>${badge(item.status)}</span></div>`).join('') : tab === 'customers' ? detail.customers.map(item => `<div class="source-row"><b>${item.full_name}</b><span>${badge(item.status)}</span></div>`).join('') : tab === 'activity' ? detail.activity.map(item => `<div class="timeline-item"><div class="timeline-dot"></div><div><b>${item.activity_type}</b><div class="timeline-copy">${item.description}</div></div></div>`).join('') : `<div class="grid grid-2">${kpi('Assigned leads', a.assignedLeads)}${kpi('Active leads', a.activeLeads)}${kpi('Follow-ups due', a.followUpsDue)}${kpi('Overdue', a.overdueFollowUps)}${kpi('Closed deals', a.closedDeals)}${kpi('Conversion', a.conversionRate)}</div><form id="edit-agent-form" class="drawer-section"><div class="form-field"><label>Full name</label><input name="full_name" value="${AureumUI.escape(a.full_name)}" required /></div><div class="form-field"><label>Phone</label><input name="phone" value="${AureumUI.escape(a.phone || '')}" /></div><div class="form-field"><label>Status</label><select name="status"><option value="active" ${a.status === 'active' ? 'selected' : ''}>Active</option><option value="inactive" ${a.status === 'inactive' ? 'selected' : ''}>Inactive</option></select></div><button class="btn btn-gold" type="submit">Save changes</button></form>`; return `<div class="drawer-backdrop" data-close-drawer></div><aside class="drawer"><div class="drawer-header"><div><div class="eyebrow">User management</div><h2>${AureumUI.escape(a.full_name)}</h2><p class="page-subtitle">${roleLabels[a.role.toUpperCase()] || a.role} · ${a.team || 'Unassigned'} · ${badge(a.status)}</p></div><button class="drawer-close" data-close-drawer>${icons.close}</button></div><div class="drawer-section"><div class="header-actions"><button class="btn btn-gold btn-sm" data-agent-message="${a.id}">Message</button><button class="btn btn-secondary btn-sm" data-agent-report="${a.id}">View report</button></div></div><div class="tabs" style="padding:0">${['overview', 'leads', 'follow-ups', 'customers', 'activity'].map(item => `<button class="tab ${tab === item ? 'active' : ''}" data-agent-tab="${item}">${item[0].toUpperCase() + item.slice(1)}</button>`).join('')}</div><div class="drawer-section">${body}</div></aside>`; }

function agentCalendarDate(value) { const raw = String(value || ''); if (/^\d{4}-\d{2}-\d{2}/.test(raw)) return raw.slice(0, 10); const date = new Date(raw); if (Number.isNaN(date.getTime())) return ''; return new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Karachi', year: 'numeric', month: '2-digit', day: '2-digit' }).format(date); }
function agentInDateRange(item, bounds) { if (!bounds) return true; const date = agentCalendarDate(item.created_at || item.createdAt); return Boolean(date && date >= bounds.start && date <= bounds.end); }
function renderAgents() { const all = state.agents.items || []; const dateBounds = window.AureumDateFilter?.query(state.agentDateRange || 'all', state.agentStartDate || '', state.agentEndDate || ''); const query = String(state.agentSearch || '').toLowerCase(); const items = all.filter(item => !query || [item.full_name, item.email, item.phone, item.role, item.team].some(value => String(value || '').toLowerCase().includes(query))).filter(item => !state.agentRoleFilter || item.role === state.agentRoleFilter).filter(item => !state.agentStatusFilter || item.status === state.agentStatusFilter).filter(item => agentInDateRange(item, dateBounds)); const summary = { total: items.length, active: items.filter(item => item.status === 'active').length, inactive: items.filter(item => item.status !== 'active').length, managers: items.filter(item => item.role === 'sales_manager').length }; const content = state.agents.loading ? AureumUI.render.loading('Loading team users') : state.agents.error ? AureumUI.render.error('Unable to load users', state.agents.error, '<button class="btn btn-secondary btn-sm" data-reload-agents>Retry</button>') : `<div class="table-wrap"><table><thead><tr><th>User</th><th>Team</th><th>Role</th><th>Assigned leads</th><th>Active leads</th><th>Closed</th><th>Follow-ups due</th><th>Status</th><th>Action</th></tr></thead><tbody>${items.map(item => `<tr><td>${person(item.full_name, item.initials, `${item.email} · ${item.phone || 'No phone'}`)}</td><td>${item.team || 'Unassigned'}</td><td>${badge(roleLabels[item.role.toUpperCase()] || item.role)}</td><td>${item.assignedLeads}</td><td>${item.activeLeads}</td><td>${item.closedDeals}</td><td>${item.followUpsDue}</td><td>${badge(item.status === 'active' ? 'Active' : 'Inactive')}</td><td><button class="table-action" data-agent-open="${item.id}">View ${icons.arrow}</button></td></tr>`).join('')}</tbody></table></div>`; return pageHeader('People and permissions', 'Users', 'Manage team users, workload, role scope, and activity without leaving the sales workspace.', '<button class="btn btn-gold" data-create-agent>+ Add user</button>') + `<section class="grid grid-4">${kpi('Total users', summary.total, isSalesManagerScopeRole(state.role) ? 'Team scope' : 'Company scope')} ${kpi('Active users', summary.active, 'Available')} ${kpi('Inactive users', summary.inactive, 'Historical access retained')} ${kpi('Sales managers', summary.managers, 'Leadership')}</section><section class="card table-card" style="margin-top:18px"><div class="filter-bar"><div class="search-box">${icons.search}<input data-agent-search value="${AureumUI.escape(state.agentSearch || '')}" placeholder="Search name, phone, email" /></div><select class="select" data-agent-role><option value="">All roles</option><option value="sales_manager">Sales Manager</option><option value="sales_agent">Sales Executive</option></select><select class="select" data-agent-status><option value="">All statuses</option><option value="active">Active</option><option value="inactive">Inactive</option></select>${window.AureumDateFilter?.render('agents', state.agentDateRange || 'all', state.agentStartDate || '', state.agentEndDate || '') || ''}<button class="btn btn-secondary btn-sm" data-reload-agents>Refresh</button></div>${content}</section>`; }

function ensureAgentDateEvents() {
  if (state.agentDateEventsBound) return;
  state.agentDateEventsBound = true;
  document.addEventListener('change', event => {
    const target = event.target;
    if (!(target instanceof Element)) return;
    if (target.matches('[data-date-filter="agents"]')) { state.agentDateRange = target.value; state.agentStartDate = ''; state.agentEndDate = ''; if (target.value !== 'custom') loadAgents(); else render(); return; }
    if (target.matches('[data-date-start="agents"]')) state.agentStartDate = target.value;
    if (target.matches('[data-date-end="agents"]')) state.agentEndDate = target.value;
  });
  document.addEventListener('click', event => {
    const target = event.target instanceof Element ? event.target.closest('[data-date-apply="agents"]') : null;
    if (target) loadAgents();
  });
}

function bind() {
  ensureAgentDateEvents();
  window.aureumFinalBind();
  document.querySelectorAll('[data-reload-chat]').forEach(el => el.addEventListener('click', loadChat));
  const chatSearch = document.querySelector('[data-chat-search]'); if (chatSearch) chatSearch.addEventListener('input', event => { const snapshot = AureumSearch.capture(event.target); state.chatSearch = event.target.value; render(); AureumSearch.restore('[data-chat-search]', snapshot); });
  const chatForm = document.querySelector('#chat-message-form'); if (chatForm) chatForm.addEventListener('submit', sendChatMessage);
  document.querySelectorAll('[data-reload-reports]').forEach(el => el.addEventListener('click', () => loadReports(true)));
  // Bind the profile action directly as well as through the delegated report listener.
  // This keeps the advisor profile click isolated from generic customer/drawer handlers
  // when the report table is replaced during a refresh.
  document.querySelectorAll('[data-report-agent-profile]').forEach(el => el.addEventListener('click', event => {
    event.preventDefault();
    event.stopImmediatePropagation();
    openReportAgent(el.dataset.reportAgentProfile);
  }));
  document.querySelectorAll('[data-report-agent]').forEach(el => el.addEventListener('click', () => openReportAgent(el.dataset.reportAgent)));
  document.querySelectorAll('[data-report-tab]').forEach(el => el.addEventListener('click', () => { state.reportAgentTab = el.dataset.reportTab; render(); }));
  document.querySelectorAll('[data-agent-open]').forEach(el => el.addEventListener('click', () => openAgent(el.dataset.agentOpen)));
  document.querySelectorAll('[data-create-agent]').forEach(el => el.addEventListener('click', () => { state.drawer = 'create-agent'; render(); }));
  document.querySelectorAll('[data-reload-agents]').forEach(el => el.addEventListener('click', loadAgents));
  document.querySelectorAll('[data-agent-tab]').forEach(el => el.addEventListener('click', () => { state.agentTab = el.dataset.agentTab; render(); }));
  document.querySelectorAll('[data-agent-message]').forEach(el => el.addEventListener('click', () => { state.drawer = null; state.screen = 'team-chat'; state.chatActive = { type: 'direct', id: el.dataset.agentMessage }; render(); loadChat().then(() => openDirectChat(el.dataset.agentMessage)); }));
  document.querySelectorAll('[data-agent-report]').forEach(el => el.addEventListener('click', () => { state.drawer = 'report-agent'; openReportAgent(el.dataset.agentReport); }));
  const agentSearch = document.querySelector('[data-agent-search]'); if (agentSearch) agentSearch.addEventListener('input', event => { const snapshot = AureumSearch.capture(event.target); state.agentSearch = event.target.value; render(); AureumSearch.restore('[data-agent-search]', snapshot); });
  const agentRole = document.querySelector('[data-agent-role]'); if (agentRole) agentRole.addEventListener('change', event => { state.agentRoleFilter = event.target.value; render(); });
  const agentStatus = document.querySelector('[data-agent-status]'); if (agentStatus) agentStatus.addEventListener('change', event => { state.agentStatusFilter = event.target.value; render(); });
  const addAgentForm = document.querySelector('#add-agent-form'); if (addAgentForm) addAgentForm.addEventListener('submit', async event => { event.preventDefault(); const data = Object.fromEntries(new FormData(addAgentForm).entries()); try { await apiFetch('/api/agents', { method: 'POST', body: JSON.stringify(data) }); state.drawer = null; await loadAgents(); showToast('Agent created'); } catch (error) { showToast(error.message); } });
  const editAgentForm = document.querySelector('#edit-agent-form'); if (editAgentForm) editAgentForm.addEventListener('submit', async event => { event.preventDefault(); const data = Object.fromEntries(new FormData(editAgentForm).entries()); try { await apiFetch(`/api/agents/${state.agentDetail.data.id}`, { method: 'PATCH', body: JSON.stringify(data) }); await openAgent(state.agentDetail.data.id); await loadAgents(); showToast('Agent updated'); } catch (error) { showToast(error.message); } });
}

/* Module 6 enhanced workspace: channels, groups, direct messages, and a closed-by-default info panel. */
state.chat = { loading: false, error: '', channels: [], groups: [], direct: [], users: [], messages: [], attachments: [], links: [], unread: {}, ...(state.chat || {}) };
state.chatRightInfoOpen = Boolean(state.chatRightInfoOpen);
state.chatSidebarOpen = typeof state.chatSidebarOpen === 'boolean' ? state.chatSidebarOpen : Boolean(window.matchMedia?.('(max-width: 620px)')?.matches);
state.chatMobileFilter = ['all', 'unread', 'groups'].includes(state.chatMobileFilter) ? state.chatMobileFilter : 'all';
state.chatGroupModalOpen = Boolean(state.chatGroupModalOpen);
state.chatGroupDraft = state.chatGroupDraft || { groupName: '', description: '', memberIds: [] };

function chatApiBase(type) { return type === 'channel' ? 'channels' : type === 'group' ? 'groups' : 'direct'; }
function activeChatEntry() { const active = state.chatActive || {}; if (active.type === 'channel') return state.chat.channels.find(item => item.id === active.id); if (active.type === 'group') return state.chat.groups.find(item => item.id === active.id); return state.chat.direct.find(item => item.user?.id === active.id)?.user; }
function chatRoleName(role) { return roleLabels[String(role || '').toUpperCase()] || String(role || '').replaceAll('_', ' '); }
function chatPresenceClass(user) { const status = String(user?.presenceStatus || user?.presence_status || '').trim().toLowerCase(); if (status === 'online' || status === 'away' || status === 'offline') return status; return user?.online ? 'online' : 'offline'; }
function chatPresenceLabel(user) { const status = chatPresenceClass(user); return `${status.slice(0, 1).toUpperCase()}${status.slice(1)}`; }
function chatInitials(user) { return user?.initials || user?.full_name?.split(' ').map(part => part[0]).slice(0, 2).join('').toUpperCase() || 'AU'; }
function chatLastPreview(item) { return item?.lastMessage?.body || item?.lastMessage || 'Start a conversation'; }
function chatSearchMatch(item, query) { return !query || [item?.name, item?.groupName, item?.user?.full_name, chatLastPreview(item)].some(value => String(value || '').toLowerCase().includes(query)); }

function renderEnhancedMessageList(messages) {
  if (!messages?.length) return '<div class="empty-state chat-empty-state"><strong>No messages yet</strong>Start the internal conversation for this chat.</div>';
  let previousDay = '';
  return messages.map(message => {
    const created = message.created_at || message.createdAt || new Date().toISOString(); const day = new Date(created).toDateString(); const separator = day !== previousDay ? `<div class="chat-date-separator"><span>${new Date(created).toLocaleDateString([], { month: 'short', day: 'numeric', year: 'numeric' })}</span></div>` : ''; previousDay = day;
    const sender = message.sender || {}; const own = sender.id === state.authUser?.id || message.sender_id === state.authUser?.id; const system = message.message_type === 'system';
    const attachment = message.attachment_name ? `<div class="attachment-preview"><span class="attachment-icon">📎</span><span><b>${AureumUI.escape(message.attachment_name)}</b>${message.attachment_url ? `<a href="${AureumUI.escape(message.attachment_url)}" download="${AureumUI.escape(message.attachment_name)}">Download attachment</a>` : '<small>Attachment metadata recorded</small>'}</span></div>` : '';
    if (system) return `${separator}<div class="chat-system-message">${AureumUI.escape(message.message_text || '')}</div>`;
    return `${separator}<article class="message ${own ? 'mine' : ''}"><div class="person-avatar">${AureumUI.escape(chatInitials(sender))}</div><div class="message-body"><div class="message-meta"><b>${AureumUI.escape(sender.full_name || 'Aureum user')}</b><span>${AureumUI.escape(chatRoleName(sender.role))}</span><time>${new Date(created).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })}</time></div><div class="message-bubble">${AureumUI.escape(message.message_text || message.body || '')}${attachment}</div></div></article>`;
  }).join('');
}
function renderChatSidebarSection(title, content, action = '') { return `<div class="chat-sidebar-section"><div class="chat-section-heading"><span>${title}</span>${action}</div>${content || '<div class="chat-sidebar-empty">Nothing here yet.</div>'}</div>`; }
function chatListTime(value) { if (!value) return ''; const date = new Date(value); return Number.isNaN(date.getTime()) ? '' : date.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' }); }
function chatListAvatar(type, label, directUser) { if (type === 'direct') return chatInitials(directUser); if (type === 'group') return '◈'; return '#'; }
function renderChatListItem({ id, type, label, preview, unread, active, presence, icon, timestamp = '', directUser }) { return `<button class="channel chat-list-item ${active ? 'active' : ''}" data-chat-${type}="${AureumUI.escape(id)}"><span class="chat-list-avatar ${type === 'direct' ? 'person' : type}">${AureumUI.escape(chatListAvatar(type, label, directUser))}</span><span class="chat-list-copy"><span class="chat-list-title">${icon || ''}${AureumUI.escape(label)}</span><small>${AureumUI.escape(preview || '')}</small></span><span class="chat-list-meta">${timestamp ? `<time>${AureumUI.escape(chatListTime(timestamp))}</time>` : ''}${presence ? `<i class="presence-dot ${presence}"></i>` : ''}${unread ? `<span class="unread">${unread}</span>` : ''}</span></button>`; }
function renderMobileChatInbox(items, filter, unreadCount, createAction = '') { return `<div class="chat-mobile-inbox"><div class="chat-mobile-inbox-title"><div><b>Chats</b><small>Internal Aureum workspace</small></div>${createAction}</div><div class="chat-mobile-filters"><button class="chat-mobile-filter ${filter === 'all' ? 'active' : ''}" data-chat-mobile-filter="all">All</button><button class="chat-mobile-filter ${filter === 'unread' ? 'active' : ''}" data-chat-mobile-filter="unread">Unread${unreadCount ? ` <span>${unreadCount}</span>` : ''}</button><button class="chat-mobile-filter ${filter === 'groups' ? 'active' : ''}" data-chat-mobile-filter="groups">Groups</button></div><div class="chat-mobile-archive"><span class="chat-mobile-archive-icon">▣</span><b>Archived</b><small>›</small></div><div class="chat-mobile-inbox-list">${items || '<div class="chat-sidebar-empty">No chats match this filter.</div>'}</div></div>`; }
function ensureMobileChatFilterEvents() { if (state.chatMobileFilterEventsBound) return; state.chatMobileFilterEventsBound = true; document.addEventListener('click', event => { const target = event.target instanceof Element ? event.target.closest('[data-chat-mobile-filter]') : null; if (!target) return; event.preventDefault(); state.chatMobileFilter = target.dataset.chatMobileFilter || 'all'; render(); }); }

function renderChatInfoPanel(active) {
  const entry = activeChatEntry() || {}; const members = entry.members || (active.type === 'channel' ? (entry.memberIds || []).map(id => state.chat.users.find(user => user.id === id) || (state.authUser?.id === id ? state.authUser : null)).filter(Boolean) : [entry].filter(item => item?.id)); const canManage = Boolean(entry.canManage); const files = state.chat.attachments || []; const links = state.chat.links || [];
  const membersMarkup = members.map(member => `<div class="member chat-info-member"><div class="person-avatar">${AureumUI.escape(chatInitials(member))}</div><div><b>${AureumUI.escape(member.full_name || member.fullName || 'Aureum user')}</b><small>${AureumUI.escape(chatRoleName(member.role))} · ${AureumUI.escape(member.team_name || member.teamName || 'Aureum workspace')}</small></div><i class="presence-dot ${chatPresenceClass(member)}"></i>${canManage && member.id !== entry.createdBy ? `<button class="table-action chat-remove-member" data-chat-remove-member="${AureumUI.escape(member.id)}" title="Remove member" aria-label="Remove ${AureumUI.escape(member.full_name || member.fullName || 'member')} from group">×</button>` : ''}</div>`).join('') || '<div class="chat-sidebar-empty">No members listed.</div>';
  const fileMarkup = files.map(file => `<div class="shared-asset"><span class="asset-icon">📎</span><div><b>${file.attachment_url ? `<a href="${AureumUI.escape(file.attachment_url)}" download="${AureumUI.escape(file.fileName || file.file_name)}">${AureumUI.escape(file.fileName || file.file_name)}</a>` : AureumUI.escape(file.fileName || file.file_name)}</b><small>${AureumUI.escape(file.fileType || file.file_type || 'file')} · ${AureumUI.escape(file.fileSize || file.file_size || 'Size pending')}</small></div></div>`).join('') || '<div class="chat-sidebar-empty">No attachments shared yet.</div>';
  const linkMarkup = links.map(link => `<a class="shared-link" href="${AureumUI.escape(link.url)}" target="_blank" rel="noreferrer"><b>${AureumUI.escape(link.title)}</b><small>${AureumUI.escape(link.sharedByName || 'Aureum user')}</small></a>`).join('') || '<div class="chat-sidebar-empty">No links shared yet.</div>';
  const memberManager = active.type === 'group' && canManage ? `<div class="chat-member-manager"><div class="chat-label">Add members</div>${(state.chat.users || []).filter(user => !members.some(member => member.id === user.id)).map(user => `<label><input type="checkbox" data-chat-member-add="${AureumUI.escape(user.id)}" /> ${AureumUI.escape(user.full_name)} <small>${AureumUI.escape(chatRoleName(user.role))}</small></label>`).join('') || '<small>Everyone in scope is already included.</small>'}<button class="btn btn-secondary btn-sm" data-chat-add-members>Save members</button></div>` : '';
  const management = active.type === 'group' && canManage ? `<section class="chat-group-management"><div class="chat-label">Group management</div><p>Manage members and group details.</p>${memberManager}<div class="chat-info-actions"><button class="btn btn-secondary btn-sm" data-chat-rename>Rename group</button><button class="btn btn-danger btn-sm" data-chat-archive>Delete group</button></div></section>` : '';
  return `<aside class="chat-details chat-info-panel" aria-label="Chat details"><div class="chat-info-header"><div><div class="eyebrow">${active.type === 'channel' ? 'Channel details' : active.type === 'group' ? 'Group details' : 'Direct message'}</div><h2>${active.type === 'channel' ? '# ' : ''}${AureumUI.escape(active.name)}</h2></div><button class="drawer-close" data-chat-close-info aria-label="Close chat details">${icons.close}</button></div><p class="page-subtitle">${AureumUI.escape(active.description || 'Internal Aureum communication')}</p>${management}<div class="chat-info-section"><div class="chat-label">${active.type === 'direct' ? 'Profile' : `Members · ${members.length}`}</div>${membersMarkup}</div><div class="chat-info-section"><div class="chat-label">Shared files</div>${fileMarkup}</div><div class="chat-info-section"><div class="chat-label">Shared links</div>${linkMarkup}<button class="btn btn-secondary btn-sm" data-chat-share-link>Share CRM link</button></div><div class="chat-info-section"><div class="chat-label">CRM references</div><div class="chat-sidebar-empty">Share a CRM record link here so the whole conversation can open the same lead, customer, or follow-up.</div></div></aside>`;
}

function renderCreateGroupModal() { if (!state.chatGroupModalOpen) return ''; const draft = state.chatGroupDraft; const users = state.chat.users || []; const selected = new Set(draft.memberIds || []); return `<div class="chat-modal-backdrop" data-chat-close-modal></div><section class="chat-modal" role="dialog" aria-modal="true" aria-labelledby="create-group-title"><div class="chat-modal-header"><div><div class="eyebrow">New internal conversation</div><h2 id="create-group-title">Create group chat</h2><p class="page-subtitle">Bring the right sales team members into one focused workspace.</p></div><button class="drawer-close" data-chat-close-modal aria-label="Close create group">${icons.close}</button></div><form id="create-group-chat-form"><div class="form-field"><label for="chat-group-name">Group name</label><input id="chat-group-name" name="groupName" required value="${AureumUI.escape(draft.groupName)}" placeholder="e.g. Lahore Leads" /></div><div class="form-field"><label for="chat-group-description">Description</label><textarea id="chat-group-description" name="description" rows="3" placeholder="What is this group for?">${AureumUI.escape(draft.description)}</textarea></div><div class="chat-member-selector"><div class="chat-label">Add members</div>${users.map(user => `<label class="chat-member-option"><input type="checkbox" data-chat-member-toggle="${AureumUI.escape(user.id)}" ${selected.has(user.id) ? 'checked' : ''} ${user.id === state.authUser?.id ? 'disabled' : ''} /><span class="person-avatar">${AureumUI.escape(chatInitials(user))}</span><span><b>${AureumUI.escape(user.full_name)}</b><small>${AureumUI.escape(chatRoleName(user.role))} · ${AureumUI.escape(user.team_name || 'Aureum workspace')}</small></span><i class="presence-dot ${chatPresenceClass(user)}"></i></label>`).join('') || '<div class="chat-sidebar-empty">No eligible users found.</div>'}</div><div class="chat-modal-footer"><button type="button" class="btn btn-secondary" data-chat-close-modal>Cancel</button><button type="submit" class="btn btn-gold">Create group</button></div></form></section>`; }
function chatActiveDescriptor() { const active = state.chatActive || { type: 'channel', id: 'channel_sales' }; const entry = activeChatEntry() || {}; return { ...active, name: active.name || entry.name || entry.groupName || entry.full_name || 'Team Chat', description: active.description || entry.description || (active.type === 'direct' ? `${chatRoleName(entry.role)} · ${chatPresenceLabel(entry)}` : 'Internal Aureum communication'), memberCount: entry.memberCount || entry.members?.length || entry.memberIds?.length || 0 }; }

function clearLocalChatUnread(active) { if (!active) return; if (active.type === 'group') { const group = state.chat.groups.find(item => item.id === active.id); if (group) group.unreadCount = 0; } else if (active.type === 'channel') { const channel = state.chat.channels.find(item => item.id === active.id); if (channel) channel.unread = 0; } else { const direct = state.chat.direct.find(item => item.user?.id === active.id); if (direct) direct.unread = 0; } if (state.chat.unread) { const bucket = active.type === 'group' ? 'groups' : active.type === 'channel' ? 'channels' : 'direct'; if (state.chat.unread[bucket]) state.chat.unread[bucket][active.id] = 0; state.chat.unread.total = Object.values(state.chat.unread).filter(value => value && typeof value === 'object').reduce((sum, value) => sum + Object.values(value).reduce((subtotal, count) => subtotal + Number(count || 0), 0), 0); } }
async function loadActiveChatData(shouldRender = true, markRead = false) { const active = chatActiveDescriptor(); state.chatActive = active; state.chat.error = ''; const requestId = (state.chatLoadRequestId || 0) + 1; state.chatLoadRequestId = requestId; try { const query = markRead ? '?markRead=1' : ''; const result = await apiFetch(`/api/chat/${chatApiBase(active.type)}/${active.id}/messages${query}`); if (requestId !== state.chatLoadRequestId) return; state.chat.messages = result.data || []; if (markRead) clearLocalChatUnread(active); const [attachments, links] = await Promise.all([apiFetch(`/api/chat/${active.id}/attachments`).catch(() => ({ data: [] })), apiFetch(`/api/chat/${active.id}/links`).catch(() => ({ data: [] }))]); if (requestId !== state.chatLoadRequestId) return; state.chat.attachments = attachments.data || []; state.chat.links = links.data || []; } catch (error) { if (requestId === state.chatLoadRequestId) state.chat.error = error.message; } if (shouldRender && requestId === state.chatLoadRequestId) render(); }
async function refreshChatIndex() { if (!state.authUser || state.screen !== 'team-chat') return; try { const [channels, groups, direct, unread] = await Promise.all([apiFetch('/api/chat/channels'), apiFetch('/api/chat/groups'), apiFetch('/api/chat/direct'), apiFetch('/api/chat/unread-counts')]); state.chat = { ...state.chat, channels: channels.data || [], groups: groups.data || [], direct: direct.data || [], unread: unread.data || {} }; if (!state.chatSidebarOpen && state.chatActive) await loadActiveChatData(false); render(); } catch { /* preserve the last visible chat state */ } }
async function loadChat() { if (!state.authUser) return; state.chat = { ...state.chat, loading: true, error: '' }; render(); try { const [channels, groups, direct, users, unread] = await Promise.all([apiFetch('/api/chat/channels'), apiFetch('/api/chat/groups'), apiFetch('/api/chat/direct'), apiFetch('/api/chat/users'), apiFetch('/api/chat/unread-counts')]); state.chat = { ...state.chat, loading: false, channels: channels.data || [], groups: groups.data || [], direct: direct.data || [], users: users.data || [], unread: unread.data || {} }; const current = state.chatActive; const valid = current && (current.type === 'channel' ? state.chat.channels.some(item => item.id === current.id) : current.type === 'group' ? state.chat.groups.some(item => item.id === current.id) : state.chat.direct.some(item => item.user.id === current.id)); state.chatActive = valid ? current : { type: 'channel', id: state.chat.channels[0]?.id || 'channel_general' }; await loadActiveChatData(false); } catch (error) { state.chat = { ...state.chat, loading: false, error: error.message }; } ensureEnhancedChatEvents(); render(); if (!state.chatTimer) state.chatTimer = window.setInterval(() => { if (state.screen === 'team-chat' && state.authUser && state.chatActive) refreshChatIndex(); }, 10000); }
async function refreshActiveChat() { if (state.chatActive) await loadActiveChatData(true); }
function closeGlobalMobileNavigationForChat() {
  state.mobileSidebarOpen = false;
}

async function openChatChannel(id, shouldRender = true) { closeGlobalMobileNavigationForChat(); state.chatRightInfoOpen = false; state.chatSidebarOpen = false; state.chatActive = { type: 'channel', id }; if (shouldRender) render(); await loadActiveChatData(true, true); }
async function openChatGroup(id) { closeGlobalMobileNavigationForChat(); state.chatRightInfoOpen = false; state.chatSidebarOpen = false; state.chatActive = { type: 'group', id }; render(); await loadActiveChatData(true, true); }
async function openDirectChat(id, shouldRender = true) { closeGlobalMobileNavigationForChat(); state.chatRightInfoOpen = false; state.chatSidebarOpen = false; state.chatActive = { type: 'direct', id }; if (shouldRender) render(); await loadActiveChatData(true, true); }

function renderChat() {
  ensureEnhancedChatEvents();
  ensureMobileChatFilterEvents();
  const active = chatActiveDescriptor();
  const query = String(state.chatSearch || '').toLowerCase();
  const channels = (state.chat.channels || []).filter(item => chatSearchMatch(item, query));
  const groups = (state.chat.groups || []).filter(item => chatSearchMatch(item, query));
  const direct = (state.chat.direct || []).filter(item => chatSearchMatch(item, query));
  const messages = state.chat.loading ? '<div class="empty-state"><strong>Loading conversations</strong>Syncing internal messages…</div>' : state.chat.error ? `<div class="empty-state"><strong>Unable to load chat</strong>${AureumUI.escape(state.chat.error)}<br/><button class="btn btn-secondary btn-sm" data-reload-chat>Retry</button></div>` : renderEnhancedMessageList(state.chat.messages);
  const createAction = ['SUPER_ADMIN', 'SALES_MANAGER', 'PROJECT_MANAGER'].includes(state.role) ? '<button class="chat-section-action" data-chat-create-group aria-label="Create group chat">+</button>' : '';
  const channelMarkup = channels.map(item => renderChatListItem({ id: item.id, type: 'channel', label: item.name, icon: '<span class="chat-item-symbol">#</span>', preview: chatLastPreview(item), unread: item.unread, timestamp: item.lastMessageAt, active: active.type === 'channel' && active.id === item.id })).join('');
  const groupMarkup = groups.map(item => renderChatListItem({ id: item.id, type: 'group', label: item.groupName, preview: chatLastPreview(item), unread: item.unreadCount, timestamp: item.lastMessage?.createdAt || item.updatedAt, active: active.type === 'group' && active.id === item.id, icon: '<span class="chat-item-symbol">◈</span>' })).join('');
  const directMarkup = direct.map(item => renderChatListItem({ id: item.user.id, type: 'direct', label: item.user.full_name, preview: item.lastMessage, unread: item.unread, timestamp: item.lastMessageAt, active: active.type === 'direct' && active.id === item.user.id, presence: chatPresenceClass(item.user), directUser: item.user })).join('');
  const allMobileItems = [
    ...channels.map(item => ({ id: item.id, type: 'channel', label: item.name, icon: '<span class="chat-item-symbol">#</span>', preview: chatLastPreview(item), unread: item.unread, timestamp: item.lastMessageAt, active: active.type === 'channel' && active.id === item.id })),
    ...groups.map(item => ({ id: item.id, type: 'group', label: item.groupName, preview: chatLastPreview(item), unread: item.unreadCount, timestamp: item.lastMessage?.createdAt || item.updatedAt, active: active.type === 'group' && active.id === item.id, icon: '<span class="chat-item-symbol">◈</span>' })),
    ...direct.map(item => ({ id: item.user.id, type: 'direct', label: item.user.full_name, preview: item.lastMessage, unread: item.unread, timestamp: item.lastMessageAt, active: active.type === 'direct' && active.id === item.user.id, presence: chatPresenceClass(item.user), directUser: item.user }))
  ].filter(item => state.chatMobileFilter === 'groups' ? item.type === 'group' : state.chatMobileFilter === 'unread' ? Number(item.unread || 0) > 0 : true).sort((a, b) => String(b.timestamp || '').localeCompare(String(a.timestamp || ''))).map(item => renderChatListItem(item)).join('');
  const mobileUnread = [...channels, ...groups, ...direct].reduce((sum, item) => sum + Number(item.unread || item.unreadCount || 0), 0);
  const panel = state.chatRightInfoOpen ? renderChatInfoPanel(active) : '';
  return `<div class="chat-screen-toolbar"><button class="btn btn-secondary btn-sm" data-reload-chat>Refresh</button></div><section class="chat-layout chat-workspace ${state.chatRightInfoOpen ? 'chat-layout-panel-open' : ''} ${state.chatSidebarOpen ? 'chat-sidebar-mobile-open' : ''}"><aside class="chat-sidebar"><div class="chat-mobile-sidebar-head"><div><b>Chats</b><small>Internal Aureum workspace</small></div></div><div class="chat-search">${icons.search}<input data-chat-search placeholder="Search chats" value="${AureumUI.escape(state.chatSearch || '')}" /></div><div class="chat-mobile-only">${renderMobileChatInbox(allMobileItems, state.chatMobileFilter, mobileUnread, createAction)}</div><div class="chat-desktop-only">${renderChatSidebarSection('Channels', channelMarkup)}${renderChatSidebarSection('Group chats', groupMarkup, createAction)}${renderChatSidebarSection('Direct messages', directMarkup)}</div><div class="chat-sidebar-footer"><span class="presence-dot online"></span> Live presence · ${state.chat.users?.length || 0} users</div></aside>${state.chatSidebarOpen ? '<div class="chat-sidebar-backdrop" data-chat-sidebar-close></div>' : ''}<main class="chat-main"><div class="chat-header chat-header-button" data-chat-info role="button" tabindex="0" aria-label="Open chat details"><div class="chat-header-leading"><button type="button" class="mobile-chat-toggle" data-chat-sidebar-toggle aria-label="Back to chats" aria-expanded="${state.chatSidebarOpen ? 'true' : 'false'}" title="Back to chats">←</button><div><div class="chat-channel-title">${active.type === 'channel' ? '# ' : ''}${AureumUI.escape(active.name)}</div><div class="chat-channel-copy">${AureumUI.escape(active.description)} · ${active.memberCount || 0} members</div></div></div><span class="chat-info-trigger">ⓘ</span></div><div class="messages">${messages}</div><form class="chat-compose" id="chat-message-form"><label class="icon-btn aureum-tooltip" data-tooltip="Attach a file" for="chat-attachment-input">📎</label><input id="chat-attachment-input" type="file" name="attachment" data-chat-attachment hidden /><span class="chat-file-name" data-chat-file-name></span><textarea name="message_text" rows="1" placeholder="Type your message..." aria-label="Message text"></textarea><button class="btn btn-gold btn-sm" type="submit">Send ${icons.arrow}</button></form></main>${panel}</section>${renderCreateGroupModal()}`;
}
function readChatFile(file) { return new Promise((resolve, reject) => { if (!file) return resolve(null); if (file.size > 1500000) return reject(new Error('Attachments must be 1.5 MB or smaller in this workspace.')); const reader = new FileReader(); reader.onload = () => resolve({ name: file.name, size: file.size, type: file.type || 'application/octet-stream', data: reader.result }); reader.onerror = () => reject(new Error('The attachment could not be read.')); reader.readAsDataURL(file); }); }
async function sendChatMessage(event) { event.preventDefault(); const form = event.currentTarget; const text = form.message_text.value.trim(); const file = form.attachment.files[0]; if (!text && !file) return; const active = state.chatActive; try { const attachment = await readChatFile(file); await apiFetch(`/api/chat/${chatApiBase(active.type)}/${active.id}/messages`, { method: 'POST', body: JSON.stringify({ message_text: text, attachment_name: attachment?.name || '', attachment_size: attachment?.size || 0, attachment_mime: attachment?.type || '', attachment_content: attachment?.data || '' }) }); form.reset(); const fileName = document.querySelector('[data-chat-file-name]'); if (fileName) fileName.textContent = ''; await refreshActiveChat(); } catch (error) { showToast(`Unable to send message: ${error.message}`); } }

function ensureEnhancedChatEvents() { if (state.chatEnhancedEventsBound) return; state.chatEnhancedEventsBound = true; document.addEventListener('click', async event => { const target = event.target instanceof Element ? event.target.closest('[data-chat-channel], [data-chat-direct], [data-chat-group], [data-chat-info], [data-chat-close-info], [data-chat-create-group], [data-chat-close-modal], [data-chat-sidebar-toggle], [data-chat-sidebar-close], [data-chat-rename], [data-chat-archive], [data-chat-add-members], [data-chat-remove-member], [data-chat-share-link]') : null; if (!target) return; if (target.matches('[data-chat-channel]')) { await openChatChannel(target.dataset.chatChannel); return; } if (target.matches('[data-chat-direct]')) { await openDirectChat(target.dataset.chatDirect); return; } if (target.matches('[data-chat-sidebar-toggle]')) { event.preventDefault(); event.stopPropagation(); state.chatRightInfoOpen = false; state.chatSidebarOpen = !state.chatSidebarOpen; render(); return; } if (target.matches('[data-chat-sidebar-close]')) { event.preventDefault(); event.stopPropagation(); state.chatSidebarOpen = false; render(); return; } if (target.matches('[data-chat-group]')) { await openChatGroup(target.dataset.chatGroup); return; } if (target.matches('[data-chat-info]') || target.matches('[data-chat-close-info]')) { state.chatRightInfoOpen = target.matches('[data-chat-info]'); render(); return; } if (target.matches('[data-chat-create-group]')) { state.chatGroupDraft = { groupName: '', description: '', memberIds: [state.authUser?.id].filter(Boolean) }; state.chatGroupModalOpen = true; render(); return; } if (target.matches('[data-chat-close-modal]')) { state.chatGroupModalOpen = false; render(); return; } if (target.matches('[data-chat-rename]')) { const name = window.prompt('Rename this group', activeChatDescriptor().name); if (name?.trim()) { try { await apiFetch(`/api/chat/groups/${state.chatActive.id}`, { method: 'PATCH', body: JSON.stringify({ groupName: name.trim() }) }); await loadChat(); state.chatRightInfoOpen = true; render(); } catch (error) { showToast(error.message); } } return; } if (target.matches('[data-chat-archive]')) { if (!window.confirm('Archive this group chat?')) return; try { await apiFetch(`/api/chat/groups/${state.chatActive.id}/archive`, { method: 'PATCH' }); state.chatActive = null; state.chatRightInfoOpen = false; await loadChat(); } catch (error) { showToast(error.message); } return; } if (target.matches('[data-chat-add-members]')) { const ids = [...document.querySelectorAll('[data-chat-member-add]:checked')].map(input => input.dataset.chatMemberAdd); if (!ids.length) { showToast('Select at least one member in the group panel.'); return; } try { await apiFetch(`/api/chat/groups/${state.chatActive.id}/members`, { method: 'POST', body: JSON.stringify({ memberIds: ids }) }); await loadChat(); state.chatRightInfoOpen = true; render(); } catch (error) { showToast(error.message); } return; } if (target.matches('[data-chat-share-link]')) { const title = window.prompt('CRM reference title', 'CRM record'); const url = window.prompt('CRM record URL', `${window.location.origin}/dashboard`); if (!title?.trim() || !url?.trim()) return; try { await apiFetch(`/api/chat/${state.chatActive.id}/links`, { method: 'POST', body: JSON.stringify({ title: title.trim(), url: url.trim() }) }); await refreshActiveChat(); state.chatRightInfoOpen = true; render(); } catch (error) { showToast(`Unable to share CRM link: ${error.message}`); } return; } if (target.matches('[data-chat-remove-member]')) { try { await apiFetch(`/api/chat/groups/${state.chatActive.id}/members/${target.dataset.chatRemoveMember}`, { method: 'DELETE' }); await loadChat(); state.chatRightInfoOpen = true; render(); } catch (error) { showToast(error.message); } } }); document.addEventListener('change', event => { const target = event.target; if (!(target instanceof Element)) return; if (target.matches('[data-chat-member-toggle]')) { const id = target.dataset.chatMemberToggle; const selected = new Set(state.chatGroupDraft.memberIds || []); if (target.checked) selected.add(id); else selected.delete(id); state.chatGroupDraft.memberIds = [...selected]; return; } if (target.matches('[data-chat-attachment]')) { const label = document.querySelector('[data-chat-file-name]'); if (label) label.textContent = target.files[0]?.name || ''; } }); document.addEventListener('submit', async event => { if (event.defaultPrevented) return; const form = event.target; if (!(form instanceof HTMLFormElement) || form.id !== 'create-group-chat-form') return; event.preventDefault(); const formData = new FormData(form); const input = { groupName: String(formData.get('groupName') || '').trim(), description: String(formData.get('description') || '').trim(), memberIds: state.chatGroupDraft.memberIds || [] }; if (!input.groupName) return; try { const result = await apiFetch('/api/chat/groups', { method: 'POST', body: JSON.stringify(input) }); state.chatGroupModalOpen = false; state.chatActive = { type: 'group', id: result.data.id }; showToast('Group chat created'); await loadChat(); } catch (error) { showToast(`Unable to create group: ${error.message}`); } }); }
/* Module 7 reports runtime: scoped, date-aware leadership reporting. */
state.reports = { loading: false, error: '', data: null, detail: null, filters: { dateRange: 'this_month', teamId: 'all', agentId: 'all', leadStatus: 'all', leadSource: 'all', followUpStatus: 'all' }, ...(state.reports || {}) };
function reportQueryString() { const filters = state.reports.filters; return new URLSearchParams(Object.entries(filters).filter(([, value]) => value && value !== 'all')).toString(); }
function reportDateText(value) { return value ? (window.AureumPreferences?.formatDate ? window.AureumPreferences.formatDate(value) : new Intl.DateTimeFormat('en-GB', { dateStyle: 'medium', timeZone: 'Asia/Karachi' }).format(new Date(value))) : '—'; }
function reportMetricCard(title, value, subtitle, variant = '') { return `<article class="report-metric-card ${variant}"><span class="report-metric-label">${AureumUI.escape(title)}</span><strong>${AureumUI.escape(String(value ?? '—'))}</strong><small>${AureumUI.escape(subtitle || 'Scoped to the selected report')}</small></article>`; }
function reportBars(points, suffix = '') { const max = Math.max(1, ...(points || []).map(point => Number(point.value) || Number(point.count) || 0)); return (points || []).map(point => { const value = Number(point.value ?? point.count) || 0; return `<div class="report-bar-row"><span>${AureumUI.escape(point.label || point.stage)}</span><div class="report-bar-track"><i style="width:${Math.round((value / max) * 100)}%"></i></div><b>${value}${suffix}</b></div>`; }).join('') || '<div class="empty-state">No report data found.</div>'; }
function reportSection(title, subtitle, body) { return `<section class="card report-section"><div class="section-title"><div><h3>${AureumUI.escape(title)}</h3><p>${AureumUI.escape(subtitle)}</p></div></div>${body}</section>`; }
function reportFilterOptions(options, selected) { return options.map(([value, label]) => `<option value="${AureumUI.escape(value)}" ${selected === value ? 'selected' : ''}>${AureumUI.escape(label)}</option>`).join(''); }
function reportTeamLabel(teamId, data) { return data?.filters?.teamLabels?.[teamId] || (teamId === 'team_a' ? 'Sales Team A' : teamId === 'team_b' ? 'Sales Team B' : teamId || 'Unassigned'); }
function reportHourLabel(hour) { const value = Number(hour); return `${value % 12 || 12} ${value < 12 ? 'AM' : 'PM'}`; }
function renderHourlyActivityReport(hourlyActivity) {
  const agents = Array.isArray(hourlyActivity?.agents) ? hourlyActivity.agents : [];
  const hourTotals = Array(24).fill(0);
  const agentSummaries = agents.map(agent => {
    const counts = Array.from({ length: 24 }, (_, hour) => Number(agent.activityByHour?.[hour]) || 0);
    counts.forEach((count, hour) => { hourTotals[hour] += count; });
    const total = counts.reduce((sum, count) => sum + count, 0);
    const peakCount = Math.max(...counts);
    return { agent, counts, total, peakHour: peakCount ? `${reportHourLabel(counts.indexOf(peakCount))} (${peakCount})` : '-' };
  });
  const grandTotal = hourTotals.reduce((sum, count) => sum + count, 0);
  const activeAgents = agentSummaries.filter(item => item.total > 0).length;
  const peakCount = Math.max(...hourTotals);
  const peakHourIndex = hourTotals.indexOf(peakCount);
  const topHour = peakCount ? `${reportHourLabel(peakHourIndex)} | ${peakCount} actions` : '-';
  const rows = agentSummaries.map(({ agent, counts, total, peakHour }) => {
    const name = AureumUI.escape(agent.agentName || 'Unnamed agent');
    const initials = AureumUI.escape(customerInitials(agent.agentName || ''));
    const cells = counts.map((count, hour) => {
      const intensity = count && peakCount ? (0.08 + (count / peakCount) * 0.4).toFixed(2) : '0';
      return `<td class="report-hour-cell ${count ? 'has-activity' : 'no-activity'}" style="--activity-level:${intensity}" aria-label="${count} actions at ${reportHourLabel(hour)}"><span>${count}</span></td>`;
    }).join('');
    return `<tr><th scope="row" class="report-hourly-agent"><div class="person"><div class="person-avatar">${initials}</div><div><div class="person-name">${name}</div><div class="person-meta">Sales agent</div></div></div></th><td class="report-hourly-total">${total}</td><td class="report-hourly-peak">${AureumUI.escape(peakHour)}</td>${cells}</tr>`;
  }).join('');
  const header = Array.from({ length: 24 }, (_, hour) => {
    const [clock, meridiem] = reportHourLabel(hour).split(' ');
    return `<th scope="col"><span>${clock}</span><small>${meridiem}</small></th>`;
  }).join('');
  const footerCells = hourTotals.map(count => {
    const intensity = count && peakCount ? (0.08 + (count / peakCount) * 0.4).toFixed(2) : '0';
    return `<td class="report-hour-cell ${count ? 'has-activity' : 'no-activity'}" style="--activity-level:${intensity}">${count}</td>`;
  }).join('');
  const footer = `<tfoot><tr><th scope="row">All agents</th><td class="report-hourly-total">${grandTotal}</td><td>-</td>${footerCells}</tr></tfoot>`;
  const content = grandTotal > 0
    ? `<div class="table-wrap report-hourly-table-wrap"><table class="report-hourly-table"><thead><tr><th scope="col">Sales agent</th><th scope="col">Actions</th><th scope="col">Peak hour</th>${header}</tr></thead><tbody>${rows}</tbody>${footer}</table></div>`
    : `<div class="report-hourly-empty"><span class="report-hourly-empty-icon">24H</span><strong>${agents.length ? 'No activity logged in this period' : 'No sales agents match these filters'}</strong><span>Try a different date range or agent filter to view hourly activity.</span></div>`;
  const startDate = hourlyActivity?.startDate ? reportDateText(hourlyActivity.startDate) : 'selected range';
  const endDate = hourlyActivity?.endDate && hourlyActivity.endDate !== hourlyActivity?.startDate ? ` - ${reportDateText(hourlyActivity.endDate)}` : '';
  const period = `${startDate}${endDate}`;
  const timezone = hourlyActivity?.timezone || 'Asia/Karachi';
  const kpis = `<div class="report-hourly-kpis"><article class="report-hourly-kpi"><span>Recorded actions</span><strong>${grandTotal}</strong><small>Across the selected period</small></article><article class="report-hourly-kpi"><span>Active agents</span><strong>${activeAgents}<span class="report-hourly-kpi-denominator"> / ${agents.length}</span></strong><small>With at least one logged action</small></article><article class="report-hourly-kpi"><span>Busiest hour</span><strong class="report-hourly-kpi-text">${AureumUI.escape(topHour)}</strong><small>Combined across all agents</small></article><article class="report-hourly-kpi"><span>Timezone</span><strong class="report-hourly-kpi-text">PKT</strong><small>${AureumUI.escape(timezone)}</small></article></div>`;
  return `<section class="card report-hourly-activity"><header class="report-hourly-header"><div class="report-hourly-heading"><span class="report-hourly-eyebrow">SALES OPERATIONS / ACTIVITY</span><h3>Hourly Activity Report</h3><p>See when each agent records CRM activity during the selected reporting period.</p></div><div class="report-hourly-period"><span>REPORTING PERIOD</span><strong>${AureumUI.escape(period)}</strong><small>Counts combined by hour of day</small></div></header>${kpis}<div class="report-hourly-toolbar"><div class="report-hourly-legend"><span>Activity intensity</span><i class="activity-legend-low"></i><small>Low</small><i class="activity-legend-high"></i><small>High</small></div><span>24-hour view / ${AureumUI.escape(timezone)}</span></div>${content}</section>`;
}
async function loadReports(force = false) { if (!state.authUser || !['SUPER_ADMIN', 'SALES_MANAGER', 'HR', 'PROJECT_MANAGER'].includes(state.role)) return; state.reports = { ...state.reports, loading: true, error: '' }; render(); try { const result = await apiFetch(`/api/reports?${reportQueryString()}`, { cacheTtl: 60 * 1000, force }); state.reports = { ...state.reports, loading: false, error: '', data: result.data }; } catch (error) { state.reports = { ...state.reports, loading: false, error: error.message, data: state.reports.data || null }; } ensureEnhancedReportEvents(); render(); }

function renderReports() {
  ensureEnhancedReportEvents(); const data = state.reports.data; const filters = state.reports.filters; const dateOptions = window.AureumReportOptions?.dateRanges || [['today', 'Today'], ['yesterday', 'Yesterday'], ['this_week', 'This Week'], ['this_month', 'This Month'], ['last_month', 'Last Month'], ['custom', 'Custom Range']];
  if (!data) return  `<div class="card report-loading-state">${state.reports.error ? `<strong>Unable to load reports</strong><p>${AureumUI.escape(state.reports.error)}</p><button class="btn btn-secondary btn-sm" data-reload-reports>Retry</button>` : '<strong>Loading reports</strong><p>Preparing report data…</p>'}</div>`;
  const summary = data.summary || {}; const agentOptions = data.filters?.agents || []; const teamOptions = data.filters?.teams || []; const leadReport = data.leadReport || {}; const customerReport = data.customerReport || {}; const followUpReport = data.followUpReport || {};
  const agentRows = data.agentReports || []; const statusOptions = [['all', 'All lead statuses'], ...(window.AureumReportEnums?.leadStatuses || []).map(value => [value, value])]; const sourceOptions = [['all', 'All lead sources'], ...(window.AureumReportEnums?.leadSources || []).map(value => [value, value])]; const followUpOptions = [['all', 'All follow-up statuses'], ...(window.AureumReportEnums?.followUpStatuses || []).map(value => [value, value])];
  const customDates = filters.dateRange === 'custom' ? `<div class="report-custom-date-fields"><label>From<input type="date" data-report-start value="${AureumUI.escape(filters.startDate || '')}" aria-label="Report start date" /></label><label>To<input type="date" data-report-end value="${AureumUI.escape(filters.endDate || '')}" aria-label="Report end date" /></label><button class="btn btn-gold btn-sm" type="button" data-report-apply-date ${filters.startDate && filters.endDate ? '' : 'disabled'}>Apply dates</button></div>` : '';
  const table = agentRows.length ? `<div class="table-wrap report-table-wrap"><table><thead><tr><th>Agent</th><th>Team</th><th>Assigned</th><th>Contacted</th><th>Hot</th><th>Follow-ups done</th><th>Overdue</th><th>Closed</th><th>Lost</th><th>Last activity</th><th>Action</th></tr></thead><tbody>${agentRows.map(row => { const id = AureumUI.escape(row.agentId); const name = AureumUI.escape(row.agentName); return `<tr><td><button class="profile-link-button" data-report-agent-profile="${id}" aria-label="Open ${name} profile">${person(name, customerInitials(row.agentName), `${row.agentRole} · ${row.status}`)}</button></td><td>${AureumUI.escape(row.teamName || 'Unassigned')}</td><td>${row.assignedLeads}</td><td>${row.contactedLeads}</td><td>${row.hotLeads}</td><td>${row.followUpsCompleted}</td><td>${row.overdueFollowUps}</td><td>${row.closedDeals}</td><td>${row.lostLeads}</td><td>${reportDateText(row.lastActivityAt)}</td><td><button class="table-action" data-report-agent="${id}">View details ${icons.arrow}</button></td></tr>`; }).join('')}</tbody></table></div>` : '<div class="empty-state"><strong>No agents found for this filter.</strong>Try another team or date range.</div>';
  const summaryCards = [reportMetricCard('Total agents', summary.totalAgents, data.scope === 'company' ? 'Company-wide scope' : 'Team scope', 'gold'), reportMetricCard('Assigned leads', summary.assignedLeads, 'Leads in selected range'), reportMetricCard('Contacted leads', summary.contactedLeads, 'Contact activity captured'), reportMetricCard('Hot leads', summary.hotLeads, 'High-intent pipeline', 'warning'), reportMetricCard('Follow-ups completed', summary.followUpsCompleted, 'Resolved touchpoints', 'success'), reportMetricCard('Overdue follow-ups', summary.overdueFollowUps, 'Action required', 'danger'), reportMetricCard('Closed deals', summary.closedDeals, 'Closed Won outcomes', 'success')].join('');
  return  `<section class="report-filter-bar card"><div class="report-filter-grid"><label>Date range<select data-report-date-range>${reportFilterOptions(dateOptions, filters.dateRange)}</select></label><label>Team<select data-report-team><option value="all">All teams</option>${teamOptions.map(team => `<option value="${AureumUI.escape(team)}" ${filters.teamId === team ? 'selected' : ''}>${AureumUI.escape(reportTeamLabel(team, data))}</option>`).join('')}</select></label><label>Agent<select data-report-agent-filter><option value="all">All agents</option>${agentOptions.map(agent => `<option value="${AureumUI.escape(agent.id)}" ${filters.agentId === agent.id ? 'selected' : ''}>${AureumUI.escape(agent.name)}</option>`).join('')}</select></label><label>Lead status<select data-report-lead-status>${reportFilterOptions(statusOptions, filters.leadStatus)}</select></label><label>Lead source<select data-report-lead-source>${reportFilterOptions(sourceOptions, filters.leadSource)}</select></label><label>Follow-up status<select data-report-followup-status>${reportFilterOptions(followUpOptions, filters.followUpStatus)}</select></label>${customDates}</div><div class="report-filter-footer"><span>Generated ${reportDateText(data.meta?.generatedAt)} · ${AureumUI.escape(data.meta?.currency || 'PKR')}</span><button class="btn btn-secondary btn-sm" data-report-clear-filters>Clear filters</button></div></section><section class="report-metric-grid">${summaryCards}</section><section class="card report-table-card"><div class="table-head"><div><div class="eyebrow">PRIMARY REPORT</div><h3>Agent-wise performance</h3><p>Open an agent to inspect leads, customers, follow-ups, and activity.</p></div><div class="report-table-head-actions"><button class="btn btn-gold btn-sm" data-report-export="agent_report">Download CSV</button><button class="btn btn-secondary btn-sm" data-reload-reports>Refresh</button><span class="badge badge-neutral">${agentRows.length} visible agents</span></div></div>${table}</section><section class="report-section-grid">${reportSection('Lead report', 'Canonical lead statuses and source performance.', `<div class="report-mini-grid">${reportMetricCard('Total leads', leadReport.totalLeads, 'Selected range')}${reportMetricCard('New leads', leadReport.newLeads, 'New intake')}${reportMetricCard('Hot leads', leadReport.hotLeads, 'High intent', 'warning')}${reportMetricCard('Closed Won', leadReport.closedWon, 'Successful deals', 'success')}</div><div class="report-bars">${reportBars(data.charts?.leadSourcePerformance)}</div>`)}${reportSection('Customer report', 'Relationship health across the permitted scope.', `<div class="report-mini-grid">${reportMetricCard('Total customers', customerReport.totalCustomers, 'Selected range')}${reportMetricCard('Active customers', customerReport.activeCustomers, 'Active relationships', 'success')}${reportMetricCard('Hot customers', customerReport.hotCustomers, 'High intent', 'warning')}${reportMetricCard('Interested', customerReport.bookingInterestedCustomers, 'Commercial readiness', 'gold')}</div>`)}${reportSection('Follow-up report', 'Completion and recovery health for selected touchpoints.', `<div class="report-mini-grid">${reportMetricCard('Total follow-ups', followUpReport.totalFollowUps, 'Selected range')}${reportMetricCard('Completed', followUpReport.completedFollowUps, `${followUpReport.completionRate || 0}% completion`, 'success')}${reportMetricCard('Overdue', followUpReport.overdueFollowUps, 'Action required', 'danger')}${reportMetricCard('Rescheduled', followUpReport.rescheduledFollowUps, 'Needs review', 'warning')}</div><div class="report-bars">${reportBars(data.charts?.followUpStatusPerformance)}</div>`)}</section>${renderHourlyActivityReport(data.hourlyActivity)}`;
}

async function openReportAgent(id) { state.drawer = 'report-agent'; state.reports.detail = null; state.reportAgentTab = 'overview'; render(); try { const result = await apiFetch(`/api/reports/agents/${id}?${reportQueryString()}`); state.reports.detail = result.data; } catch (error) { state.reports.detail = { error: error.message }; } render(); }
window.aureumOpenReportAgent = openReportAgent;
function reportDetailTable(headers, rows, empty = 'No report data found.') { if (!rows?.length) return `<div class="empty-state">${AureumUI.escape(empty)}</div>`; return `<div class="table-wrap report-detail-table"><table><thead><tr>${headers.map(header => `<th>${AureumUI.escape(header)}</th>`).join('')}</tr></thead><tbody>${rows.map(row => `<tr>${row.map(cell => `<td>${cell}</td>`).join('')}</tr>`).join('')}</tbody></table></div>`; }
function renderReportDrawer() { const detail = state.reports.detail; if (!detail) return `<div class="drawer-backdrop" data-close-drawer></div><aside class="drawer report-drawer"><div class="drawer-header"><h2>Loading report…</h2><button class="drawer-close" data-close-drawer>${icons.close}</button></div>${AureumUI.render.loading('Loading agent details')}</aside>`; if (detail.error) return `<div class="drawer-backdrop" data-close-drawer></div><aside class="drawer report-drawer"><div class="drawer-header"><h2>Unable to load agent</h2><button class="drawer-close" data-close-drawer>${icons.close}</button></div><div class="empty-state">${AureumUI.escape(detail.error)}</div></aside>`; const agent = detail.agent; const tab = state.reportAgentTab || 'overview'; const overview = detail.overview || {}; let body = ''; if (tab === 'leads') body = reportDetailTable(['Lead', 'Phone', 'Interested in', 'Source', 'Status', 'Created', 'Next follow-up'], detail.leads.map(item => [`<b>${AureumUI.escape(item.leadName)}</b>`, AureumUI.escape(item.phone || '—'), AureumUI.escape(item.interestedIn), AureumUI.escape(item.leadSource), badge(item.status), reportDateText(item.createdAt), AureumUI.escape(item.nextFollowUpAt || '—')])); else if (tab === 'follow-ups') body = reportDetailTable(['Customer', 'Type', 'Due', 'Time', 'Priority', 'Status'], detail.followUps.map(item => [`<b>${AureumUI.escape(item.customerName)}</b>`, AureumUI.escape(item.followUpType), reportDateText(item.dueDate), AureumUI.escape(item.dueTime || '—'), badge(item.priority), badge(item.status)])); else if (tab === 'customers') body = reportDetailTable(['Customer', 'Phone', 'Interested in', 'Status', 'Budget', 'Next follow-up'], detail.customers.map(item => [`<b>${AureumUI.escape(item.customerName)}</b>`, AureumUI.escape(item.phone || '—'), AureumUI.escape(item.interestedIn), badge(item.customerStatus), AureumUI.escape(String(item.budget || '—')), AureumUI.escape(item.nextFollowUpAt || '—')])); else if (tab === 'activity') body = `<div class="timeline">${(detail.activity || []).map(item => `<div class="timeline-item"><div class="timeline-dot"></div><div><b>${AureumUI.escape(item.activityType)}</b><div class="timeline-copy">${AureumUI.escape(item.description)}</div><div class="timeline-time">${reportDateText(item.createdAt)}</div></div></div>`).join('') || '<div class="empty-state">No activity recorded.</div>'}</div>`; else body = `<div class="report-drawer-metrics">${reportMetricCard('Assigned leads', overview.assignedLeads)}${reportMetricCard('Contacted leads', overview.contactedLeads)}${reportMetricCard('Hot leads', overview.hotLeads, 'High intent', 'warning')}${reportMetricCard('Completed follow-ups', overview.followUpsCompleted, 'Resolved', 'success')}${reportMetricCard('Overdue follow-ups', overview.overdueFollowUps, 'Action required', 'danger')}${reportMetricCard('Customers handled', overview.customersHandled)}${reportMetricCard('Closed deals', overview.closedDeals, 'Closed Won', 'success')}</div><div class="drawer-section"><h3>Recent activity</h3><div class="timeline">${(detail.activity || []).slice(0, 3).map(item => `<div class="timeline-item"><div class="timeline-dot"></div><div><b>${AureumUI.escape(item.activityType)}</b><div class="timeline-copy">${AureumUI.escape(item.description)}</div></div></div>`).join('') || '<div class="empty-state">No recent activity.</div>'}</div></div>`;
  return `<div class="drawer-backdrop" data-close-drawer></div><aside class="drawer report-drawer"><div class="drawer-header"><div><div class="eyebrow">Agent performance</div><h2>${AureumUI.escape(agent.agentName)}</h2><p class="page-subtitle">${AureumUI.escape(agent.agentRole)} · ${AureumUI.escape(agent.teamName || 'Unassigned')} · ${badge(agent.status)}</p></div><button class="drawer-close" data-close-drawer>${icons.close}</button></div><div class="drawer-section"><div class="header-actions"><button class="btn btn-gold btn-sm" data-agent-message="${AureumUI.escape(agent.agentId)}">Message agent</button><button class="btn btn-secondary btn-sm" data-report-export="agent_report">Download CSV</button></div></div><div class="tabs report-drawer-tabs">${['overview', 'leads', 'follow-ups', 'customers', 'activity'].map(item => `<button class="tab ${tab === item ? 'active' : ''}" data-report-tab="${item}">${item[0].toUpperCase() + item.slice(1)}</button>`).join('')}</div><div class="drawer-section">${body}</div></aside>`; }

async function downloadReport(reportType = 'agent_report') { const filters = state.reports?.filters || {}; const response = await fetch(apiUrl('/api/reports/export'), { method: 'POST', credentials: 'include', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ reportType, ...filters }) }); if (!response.ok) { const body = await response.json().catch(() => ({})); throw new Error(body.error || 'Report download failed'); } const blob = await response.blob(); const url = URL.createObjectURL(blob); const link = document.createElement('a'); link.href = url; link.download = `aureum-${reportType}.csv`; document.body.appendChild(link); link.click(); link.remove(); URL.revokeObjectURL(url); showToast('Report downloaded as CSV'); }
/* Goal-based Sales Activity Report V1: the declarations below intentionally
   replace the legacy report renderer while preserving compatibility for other modules. */
const SALES_REPORT_DEFAULT_FILTERS = Object.freeze({ dateRange: 'this_month', teamId: 'all', agentId: 'all', leadStatus: 'all', leadSource: 'all', followUpStatus: 'all', clientType: 'all', city: 'all', sortBy: 'overdue', sortDirection: 'desc', startDate: '', endDate: '' });
state.reports.filters = { ...SALES_REPORT_DEFAULT_FILTERS, ...(state.reports.filters || {}) };

function reportQueryString() {
  return new URLSearchParams(Object.entries(state.reports.filters || {}).filter(([, value]) => value && value !== 'all')).toString();
}
function reportDateText(value) {
  if (!value) return '-';
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return String(value);
  return new Intl.DateTimeFormat('en-GB', { timeZone: 'Asia/Karachi', dateStyle: 'medium', timeStyle: 'short' }).format(date);
}
function reportDuration(seconds) {
  const value = Math.max(0, Number(seconds) || 0);
  if (!value) return 'No qualifying response';
  const hours = Math.floor(value / 3600);
  const minutes = Math.round((value % 3600) / 60);
  return hours ? `${hours}h ${minutes}m` : `${minutes}m`;
}
function reportMetricCard(title, value, subtitle, variant = '') {
  return `<article class="report-metric-card ${variant}" aria-label="${AureumUI.escape(title)}: ${AureumUI.escape(String(value ?? 0))}"><span class="report-metric-label">${AureumUI.escape(title)}</span><strong>${AureumUI.escape(String(value ?? 0))}</strong><small>${AureumUI.escape(subtitle || 'Selected report scope')}</small></article>`;
}
function reportFilterOptions(options, selected) {
  return options.map(([value, label]) => `<option value="${AureumUI.escape(value)}" ${selected === value ? 'selected' : ''}>${AureumUI.escape(label)}</option>`).join('');
}
function reportTeamLabel(teamId, data) {
  return data?.filters?.teamLabels?.[teamId] || teamId || 'Unassigned';
}
function reportHourLabel(hour) {
  const value = Number(hour);
  return `${value % 12 || 12} ${value < 12 ? 'AM' : 'PM'}`;
}
function reportFiltersFromUrl(search, defaults = SALES_REPORT_DEFAULT_FILTERS) {
  const params = new URLSearchParams(search || '');
  const filters = { ...defaults };
  Object.keys(defaults).forEach(key => {
    const value = params.get(`report_${key}`);
    if (value !== null && value !== '') filters[key] = value;
  });
  if (!params.has('report_agentId')) {
    const legacyAgentId = params.get('agentId');
    if (legacyAgentId) filters.agentId = legacyAgentId;
  }
  if (!['all', 'today', 'yesterday', 'tomorrow', 'this_week', 'this_month', 'last_month', 'custom'].includes(filters.dateRange)) filters.dateRange = defaults.dateRange;
  if (!['agent', 'assigned', 'contacted', 'artPercent', 'overdue', 'closedWon', 'notInterested', 'lastActivityAt'].includes(filters.sortBy)) filters.sortBy = defaults.sortBy;
  if (!['asc', 'desc'].includes(filters.sortDirection)) filters.sortDirection = defaults.sortDirection;
  if (!/^\d{4}-\d{2}-\d{2}$/.test(filters.startDate)) filters.startDate = '';
  if (!/^\d{4}-\d{2}-\d{2}$/.test(filters.endDate)) filters.endDate = '';
  if (filters.dateRange === 'custom' && (!filters.startDate || !filters.endDate || filters.endDate < filters.startDate)) {
    filters.dateRange = defaults.dateRange;
    filters.startDate = '';
    filters.endDate = '';
  }
  return filters;
}
function restoreReportFiltersFromUrl() {
  if (!window.location || !/\/reports\/?$/.test(window.location.pathname)) return false;
  const locationKey = `${window.location.pathname}${window.location.search}`;
  if (state.reports.reportUrlStateSource === locationKey) return false;
  state.reports.filters = reportFiltersFromUrl(window.location.search);
  state.reports.reportUrlStateSource = locationKey;
  return true;
}
function syncReportUrlState() {
  if (!window.history?.replaceState) return;
  const url = new URL(window.location.href);
  url.searchParams.delete('agentId');
  Object.keys(SALES_REPORT_DEFAULT_FILTERS).forEach(key => url.searchParams.delete(`report_${key}`));
  Object.entries(state.reports.filters || {}).forEach(([key, value]) => {
    if (value && value !== 'all' && value !== SALES_REPORT_DEFAULT_FILTERS[key]) url.searchParams.set(`report_${key}`, value);
  });
  window.history.replaceState(window.history.state, '', url);
  state.reports.reportUrlStateSource = `${url.pathname}${url.search}`;
}
function renderGoalHourlyActivity(rows = []) {
  const totals = rows.reduce((sum, row) => ({ call: sum.call + Number(row.call || 0), meeting: sum.meeting + Number(row.meeting || 0), message: sum.message + Number(row.message || 0), visit: sum.visit + Number(row.visit || 0), followUps: sum.followUps + Number(row.followUps || 0), total: sum.total + Number(row.total || 0) }), { call: 0, meeting: 0, message: 0, visit: 0, followUps: 0, total: 0 });
  const body = rows.map(row => `<tr><th scope="row">${reportHourLabel(row.hour)}</th><td>${row.call || 0}</td><td>${row.meeting || 0}</td><td>${row.message || 0}</td><td>${row.visit || 0}</td><td>${row.followUps || 0}</td><td><strong>${row.total || 0}</strong></td></tr>`).join('');
  return `<section class="card report-goal-section report-hourly-activity"><div class="table-head"><div><div class="eyebrow">11 AM-9 PM / PKT</div><h3>Hourly activity report</h3><p>Calls, meetings, messages, visits, and follow-up tasks from source activity records.</p></div><span class="badge badge-neutral">${totals.total} recorded</span></div><div class="table-wrap report-hourly-table-wrap"><table class="report-hourly-table"><thead><tr><th>Hour</th><th>Calls</th><th>Meetings</th><th>Messages</th><th>Visits</th><th>Follow-ups</th><th>Total</th></tr></thead><tbody>${body}</tbody><tfoot><tr><th>Working-day total</th><td>${totals.call}</td><td>${totals.meeting}</td><td>${totals.message}</td><td>${totals.visit}</td><td>${totals.followUps}</td><td><strong>${totals.total}</strong></td></tr></tfoot></table></div></section>`;
}
function renderActivityMix(byType = {}) {
  const rows = [['Call', byType.call || 0], ['Message', byType.message || 0], ['Arrange meeting', byType.arrange_meeting || 0], ['Meet client', byType.meet_client || 0], ['Follow-ups', byType.follow_ups || 0], ['Unmapped (QA)', byType.unmapped || 0]];
  const max = Math.max(1, ...rows.map(([, count]) => Number(count) || 0));
  return rows.map(([label, count]) => `<div class="report-bar-row"><span>${AureumUI.escape(label)}</span><div class="report-bar-track"><i style="width:${Math.round((Number(count) / max) * 100)}%"></i></div><b>${count}</b></div>`).join('');
}
function renderFollowUpHealth(health = {}) {
  return ['Pending', 'Contacted', 'Completed', 'Overdue', 'Missed', 'Rescheduled', 'Cancelled'].map(status => {
    const count = Number(health[status] || 0);
    return reportMetricCard(status, count, status === 'Overdue' && count ? 'Needs attention' : 'Current filtered state', status === 'Overdue' && count ? 'danger' : status === 'Completed' ? 'success' : '');
  }).join('');
}
function renderTopActivityAgents(rows = []) {
  if (!rows.length) return '<div class="empty-state"><strong>No activity agents found</strong>No source activity matches the selected filters.</div>';
  return `<ol class="report-top-agents">${rows.map((row, index) => `<li><span class="report-rank">${index + 1}</span><div><strong>${AureumUI.escape(row.agentName)}</strong><small>${AureumUI.escape(row.teamName || 'Unassigned')}</small></div><b>${row.totalActivities || 0} activities</b></li>`).join('')}</ol>`;
}
function reportSortButton(label, key, filters) {
  const active = filters.sortBy === key;
  const direction = active ? filters.sortDirection : 'desc';
  return `<button type="button" class="report-sort-button ${active ? 'active' : ''}" data-report-sort="${key}" aria-label="Sort by ${AureumUI.escape(label)}">${AureumUI.escape(label)}${active ? ` <span aria-hidden="true">${direction === 'asc' ? '↑' : '↓'}</span>` : ''}</button>`;
}
async function loadReports(force = false) {
  if (!state.authUser || !['SUPER_ADMIN', 'SALES_MANAGER', 'HR', 'PROJECT_MANAGER'].includes(state.role)) return;
  restoreReportFiltersFromUrl();
  state.reports = { ...state.reports, loading: true, error: '' };
  syncReportUrlState();
  render();
  try {
    const result = await apiFetch(`/api/reports/sales-activity?${reportQueryString()}`, { cacheTtl: 0, force: true });
    state.reports = { ...state.reports, loading: false, error: '', data: result.data, apiMeta: result.meta || {} };
    if (['SUPER_ADMIN', 'SALES_MANAGER', 'PROJECT_MANAGER'].includes(state.role)) {
      try {
        const agentId = state.reports.filters.agentId;
        const coaching = await apiFetch(`/api/reports/coaching-actions${agentId && agentId !== 'all' ? `?agentId=${encodeURIComponent(agentId)}` : ''}`, { cacheTtl: 0, force: true });
        state.reports = { ...state.reports, coachingActions: coaching.data || [], coachingError: '' };
      } catch (coachingError) {
        state.reports = { ...state.reports, coachingActions: state.reports.coachingActions || [], coachingError: coachingError.message };
      }
    }
  } catch (error) {
    state.reports = { ...state.reports, loading: false, error: error.message, data: state.reports.data || null };
  }
  render();
}

function renderManagerCoachingPanel(data = state.reports?.data) {
  if (!data || !['SUPER_ADMIN', 'SALES_MANAGER', 'PROJECT_MANAGER'].includes(state.role)) return `<section class="card report-goal-section"><div class="section-title"><div><div class="eyebrow">MANAGER COACHING</div><h3>Manager remarks</h3><p>Structured coaching actions are available to permitted sales leadership.</p></div></div><div class="empty-state"><strong>Manager-only workspace</strong>Coaching actions are not exposed for this role.</div></section>`;
  const agents = data.filters?.agents || [];
  const actions = state.reports.coachingActions || [];
  const metricOptions = [['overdue_follow_ups','Overdue follow-ups'],['art_percent','ART%'],['contact_coverage','Contact coverage'],['assigned_leads','Assigned leads'],['closed_won','Closed Won'],['not_interested','Not Interested'],['call','Calls'],['message','Messages'],['arrange_meeting','Arrange meeting'],['meet_client','Meet client'],['follow_ups','Follow-ups']];
  const actionMarkup = actions.length ? `<div class="coaching-action-list">${actions.map(item => `<article class="coaching-action-item"><div><strong>${AureumUI.escape(item.agent_name || 'Sales agent')}</strong> <span class="badge badge-neutral">${AureumUI.escape(item.priority || 'normal')}</span> <span class="badge badge-neutral">${AureumUI.escape((item.status || 'pending').replace('_',' '))}</span><p>${AureumUI.escape(item.action_text || '')}</p><small>${AureumUI.escape(item.metric_key || '')} · Due ${reportDateText(item.due_date)}</small><small>${item.agent_acknowledged_at ? `Acknowledged${item.agent_acknowledgement ? `: ${AureumUI.escape(item.agent_acknowledgement)}` : ''}` : 'Awaiting agent acknowledgement'}</small></div><label class="coaching-status-control">Update status<select data-coaching-status="${AureumUI.escape(item.id)}" data-current-status="${AureumUI.escape(item.status || 'pending')}"><option value="pending" ${item.status === 'pending' ? 'selected' : ''}>Pending</option><option value="in_progress" ${item.status === 'in_progress' ? 'selected' : ''}>In progress</option><option value="completed" ${item.status === 'completed' ? 'selected' : ''}>Completed</option></select></label></article>`).join('')}</div>` : '<div class="empty-state"><strong>No coaching actions yet</strong>Create a clear next step tied to an agent metric.</div>';
  return `<section class="card report-goal-section manager-coaching-panel"><div class="section-title"><div><div class="eyebrow">MANAGER COACHING</div><h3>Manager remarks and action plan</h3><p>Actions are linked to this report snapshot and recorded with an owner and due date.</p></div></div>${state.reports.coachingError ? `<div class="empty-state" role="status">${AureumUI.escape(state.reports.coachingError)}</div>` : ''}<form class="coaching-action-form" id="manager-coaching-form"><label>Sales agent<select name="agentId" required><option value="">Choose agent</option>${agents.map(agent => `<option value="${AureumUI.escape(agent.id)}" ${state.reports.filters.agentId === agent.id ? 'selected' : ''}>${AureumUI.escape(agent.name)}</option>`).join('')}</select></label><label>Metric<select name="metricKey" required>${metricOptions.map(([key,label]) => `<option value="${key}">${label}</option>`).join('')}</select></label><label>Priority<select name="priority"><option value="normal">Normal</option><option value="low">Low</option><option value="high">High</option><option value="urgent">Urgent</option></select></label><label>Due date<input type="date" name="dueDate" required /></label><label class="coaching-action-wide">Manager remark / action<textarea name="actionText" rows="3" maxlength="2000" required placeholder="Write a specific, measurable next step."></textarea></label><button class="btn btn-gold btn-sm" type="submit" ${agents.length ? '' : 'disabled'}>Save coaching action</button><small>Report snapshot: ${AureumUI.escape(data.snapshotId || '')}. Saving sends the agent an in-app notification.</small></form>${actionMarkup}</section>`;
}
function renderReports() {
  ensureEnhancedReportEvents();
  const data = state.reports.data;
  const filters = state.reports.filters;
  if (!data) return `<div class="card report-loading-state" role="status">${state.reports.error ? `<strong>Unable to load Sales Activity Report</strong><p>${AureumUI.escape(state.reports.error)}</p><button class="btn btn-secondary btn-sm" data-reload-reports>Retry</button>` : '<strong>Loading Sales Activity Report</strong><p>Preparing a permission-scoped source snapshot.</p>'}</div>`;
  const summary = data.summary || {};
  const agentRows = data.agents || [];
  const agentOptions = data.filters?.agents || [];
  const teamOptions = data.filters?.teams || [];
  const cityOptions = data.filters?.cities || [];
  const dateOptions = [['all', 'All dates'], ['today', 'Today'], ['yesterday', 'Yesterday'], ['tomorrow', 'Tomorrow'], ['this_week', 'This week'], ['this_month', 'This month'], ['last_month', 'Last month'], ['custom', 'Custom range']];
  const statusOptions = [['all', 'All lead statuses'], ...(window.AureumReportEnums?.leadStatuses || []).map(value => [value, value])];
  const sourceOptions = [['all', 'All lead sources'], ...(window.AureumReportEnums?.leadSources || []).map(value => [value, value])];
  const followUpOptions = [['all', 'All follow-up statuses'], ...(window.AureumReportEnums?.followUpStatuses || []).map(value => [value, value])];
  const customDates = filters.dateRange === 'custom' ? `<div class="report-custom-date-fields"><label>From<input type="date" data-report-start value="${AureumUI.escape(filters.startDate || '')}" /></label><label>To<input type="date" data-report-end value="${AureumUI.escape(filters.endDate || '')}" /></label><button class="btn btn-gold btn-sm" data-report-apply-date ${filters.startDate && filters.endDate ? '' : 'disabled'}>Apply dates</button></div>` : '';
  const table = agentRows.length ? `<div class="table-wrap report-table-wrap"><table class="report-goal-table"><thead><tr><th>${reportSortButton('Agent', 'agent', filters)}</th><th>${reportSortButton('Assigned', 'assigned', filters)}</th><th>${reportSortButton('Contacted', 'contacted', filters)}</th><th title="24-hour first-response SLA success rate">${reportSortButton('ART%', 'artPercent', filters)}</th><th>${reportSortButton('Overdue', 'overdue', filters)}</th><th>${reportSortButton('Closed', 'closedWon', filters)}</th><th>${reportSortButton('Not Interested', 'notInterested', filters)}</th><th>${reportSortButton('Last Activity', 'lastActivityAt', filters)}</th><th>Action</th></tr></thead><tbody>${agentRows.map(row => {
    const id = AureumUI.escape(row.agentId);
    const overdue = Number(row.overdueFollowUps || 0);
    return `<tr data-report-agent-row="${id}"><td class="report-sticky-agent"><button class="profile-link-button" data-report-agent-profile="${id}">${person(AureumUI.escape(row.agentName), customerInitials(row.agentName), AureumUI.escape([row.agentRole, row.teamName || 'Unassigned'].filter(Boolean).join(' | ')))}</button></td><td>${row.assignedLeads || 0}</td><td><strong>${row.contactedLeads || 0}</strong><small class="report-cell-subtext">${row.contactCoveragePercent || 0}% coverage</small></td><td><strong title="Average response: ${AureumUI.escape(reportDuration(row.averageResponseSeconds))}">${row.responseSlaRatePercent || 0}%</strong><small class="report-cell-subtext">${AureumUI.escape(reportDuration(row.averageResponseSeconds))} avg</small></td><td class="${overdue ? 'report-overdue-cell' : ''}"><button type="button" data-report-overdue-agent="${id}" ${overdue ? '' : 'disabled'}><strong>${overdue}</strong><small>${overdue ? 'Needs attention' : 'On track'}</small></button></td><td>${row.closedWonCount || 0}</td><td>${row.notInterestedCount || 0}</td><td>${reportDateText(row.lastActivityAt)}</td><td><button class="table-action" data-report-agent="${id}">View details ${icons.arrow}</button></td></tr>`;
  }).join('')}</tbody></table></div>` : '<div class="empty-state"><strong>No agents match the selected filters</strong>Clear or change the report filters to view another scope.</div>';
  const cards = [
    reportMetricCard('Assigned leads', summary.assignedLeads, 'Current permitted ownership', 'gold'),
    reportMetricCard('Contacted leads', summary.contactedLeads, `${summary.contactCoveragePercent || 0}% coverage`),
    reportMetricCard('Contact coverage', `${summary.contactCoveragePercent || 0}%`, 'Distinct leads with contact'),
    reportMetricCard('ART%', `${summary.responseSlaRatePercent || 0}%`, `24-hour first-response SLA | ${reportDuration(summary.averageResponseSeconds)} average`),
    reportMetricCard('Overdue follow-ups', summary.overdueFollowUps, summary.overdueFollowUps ? 'Needs attention' : 'On track', summary.overdueFollowUps ? 'danger' : ''),
    reportMetricCard('Closed Won', summary.closedWonCount, 'Successful outcomes', 'success'),
    reportMetricCard('Not Interested', summary.notInterestedCount, 'Canonical terminal outcome'),
    reportMetricCard('Recorded activities', summary.totalActivities, 'Distinct source events')
  ].join('');
  // Keep the production report focused on its decision-making surface. The
  // extended activity, recovery, conversion, lead-overview, ranking, and
  // coaching panels are intentionally excluded from the rendered page. Their
  // source data and APIs remain available for drill-downs and CSV exports.
  return `<section class="card report-goal-header"><div><div class="eyebrow">REPORTS / SALES ACTIVITY</div><h2>Sales Activity Report</h2><p>Review calls, follow-ups, meetings, messages, client visits, and next-contact performance.</p></div><div class="report-freshness"><span class="badge badge-success">Fresh snapshot</span><small>${AureumUI.escape(data.scope?.label || 'Permitted scope')}</small><strong>Updated ${reportDateText(data.generatedAt)}</strong><span>Asia/Karachi</span></div><div class="header-actions"><button class="btn btn-secondary btn-sm" data-reload-reports>Refresh</button><button class="btn btn-gold btn-sm" data-report-export="agent_report">Download CSV</button></div></section><section class="report-filter-bar card"><div class="report-filter-grid"><label>Date range<select data-report-date-range>${reportFilterOptions(dateOptions, filters.dateRange)}</select></label><label>Team<select data-report-team><option value="all">All teams</option>${teamOptions.map(team => `<option value="${AureumUI.escape(team)}" ${filters.teamId === team ? 'selected' : ''}>${AureumUI.escape(reportTeamLabel(team, data))}</option>`).join('')}</select></label><label>Agent<select data-report-agent-filter><option value="all">All agents</option>${agentOptions.map(agent => `<option value="${AureumUI.escape(agent.id)}" ${filters.agentId === agent.id ? 'selected' : ''}>${AureumUI.escape(agent.name)}</option>`).join('')}</select></label><label>Lead status<select data-report-lead-status>${reportFilterOptions(statusOptions, filters.leadStatus)}</select></label><label>Lead source<select data-report-lead-source>${reportFilterOptions(sourceOptions, filters.leadSource)}</select></label><label>Follow-up status<select data-report-followup-status>${reportFilterOptions(followUpOptions, filters.followUpStatus)}</select></label><label>Client type<select data-report-client-type>${reportFilterOptions([['all', 'All clients'], ['local', 'Local'], ['international', 'International'], ['unknown', 'Unknown']], filters.clientType)}</select></label><label>City<select data-report-city><option value="all">All cities</option>${cityOptions.map(city => `<option value="${AureumUI.escape(city)}" ${filters.city === city ? 'selected' : ''}>${AureumUI.escape(city)}</option>`).join('')}</select></label>${customDates}</div><div class="report-filter-footer"><span>Snapshot ${AureumUI.escape(data.snapshotId || '')}</span><button class="btn btn-secondary btn-sm" data-report-clear-filters>Clear all filters</button></div></section><section class="report-metric-grid report-goal-metrics">${cards}</section><section class="card report-table-card"><div class="table-head"><div><div class="eyebrow">GOAL 1 / ACCOUNTABILITY</div><h3>Agent-wise performance</h3><p>Overdue work appears first. ART% is the 24-hour first-response SLA success rate.</p></div><span class="badge badge-neutral">${agentRows.length} agents</span></div>${table}</section>`;
}
function reportInsightList(rows = []) {
  return `<div class="report-insight-list">${rows.map(([label, value, note, tone = '']) => `<div class="report-insight-row ${tone}"><div><strong>${AureumUI.escape(label)}</strong><small>${AureumUI.escape(note || '')}</small></div><b>${AureumUI.escape(String(value ?? 0))}</b></div>`).join('')}</div>`;
}
function reportActivityPerformance(data = {}) {
  const byType = data.activity?.byType || {};
  const cards = [
    reportMetricCard('Total activities', data.activity?.total || 0, 'Selected report period', 'gold'),
    reportMetricCard('Calls', byType.call || 0, 'Recorded call tasks'),
    reportMetricCard('Arrange meetings', byType.arrange_meeting || 0, 'Meetings scheduled', 'success'),
    reportMetricCard('Messages', byType.message || 0, 'WhatsApp, SMS, email'),
    reportMetricCard('Meet clients', byType.meet_client || 0, 'Client and site visits', 'warning'),
    reportMetricCard('Follow-ups', byType.follow_ups || 0, 'Recorded follow-up tasks')
  ].join('');
  return `<section class="card report-goal-section report-activity-performance"><div class="section-title"><div><div class="eyebrow">ACTIVITY PERFORMANCE</div><h3>Recorded sales activity</h3><p>Source-backed volume using the same five task types as Follow-ups.</p></div><span class="badge badge-neutral">${Number(data.activity?.total || 0)} activities</span></div><div class="report-performance-grid">${cards}</div></section>`;
}
function reportNextContactSection(performance = {}) {
  return `<section class="card report-goal-section"><div class="section-title"><div><div class="eyebrow">NEXT-CONTACT PERFORMANCE</div><h3>Next contact queue</h3><p>Due, completed, overdue, and recovery outcomes for the selected period.</p></div><span class="badge badge-neutral">${Number(performance.total || 0)} tasks</span></div>${reportInsightList([
    ['Due next', performance.due || 0, 'Pending or contacted', ''],
    ['Completed', performance.completed || 0, `${performance.completionRate || 0}% completion rate`, 'success'],
    ['Overdue', performance.overdue || 0, 'Needs immediate attention', performance.overdue ? 'danger' : ''],
    ['Missed', performance.missed || 0, 'Customer action was missed', performance.missed ? 'warning' : ''],
    ['Rescheduled', performance.rescheduled || 0, 'Moved to another contact date', '']
  ])}</section>`;
}
function reportConversionSection(conversion = {}) {
  return `<section class="card report-goal-section"><div class="section-title"><div><div class="eyebrow">CONVERSION SNAPSHOT</div><h3>Pipeline movement</h3><p>Contact and outcome movement from the current filtered lead scope.</p></div></div>${reportInsightList([
    ['Assigned leads', conversion.assigned || 0, 'Current report scope'],
    ['Contacted leads', conversion.contacted || 0, `${conversion.contactRate || 0}% contact rate`, 'success'],
    ['Closed Won', conversion.closedWon || 0, `${conversion.winRate || 0}% win rate`, 'success'],
    ['Not Interested', conversion.notInterested || 0, 'Canonical terminal outcome', 'warning']
  ])}</section>`;
}
function reportLeadOverviewSection(overview = {}) {
  const cards = [
    reportMetricCard('Total leads', overview.total || 0, 'Records contributing to this report', 'gold'),
    reportMetricCard('New', overview.New || 0, 'New intake'),
    reportMetricCard('Contacted', overview.Contacted || 0, 'Status marked Contacted'),
    reportMetricCard('Hot', overview.Hot || 0, 'High intent', 'warning'),
    reportMetricCard('Follow-up', overview['Follow-up'] || 0, 'Active follow-up stage'),
    reportMetricCard('Closed Won', overview['Closed Won'] || 0, 'Successful outcomes', 'success'),
    reportMetricCard('Not Interested', overview['Not Interested'] || 0, 'Closed opportunity')
  ].join('');
  return `<section class="card report-goal-section report-lead-overview"><div class="section-title"><div><div class="eyebrow">LEAD OVERVIEW</div><h3>Lead status snapshot</h3><p>Lead records contributing to the same report scope and date filters.</p></div></div><div class="report-performance-grid report-lead-overview-grid">${cards}</div></section>`;
}
function completeGoalReportMarkup(markup, data) {
  if (!markup || !data) return markup;
  const activityMarker = '<section class="report-section-grid"><section class="card report-goal-section"><div class="section-title"><div><div class="eyebrow">GOAL 3 / CONTACT COVERAGE</div>';
  const hourlyMarker = '<section class="card report-goal-section report-hourly-activity">';
  const rankingMarker = '<section class="report-section-grid"><section class="card report-goal-section"><div class="section-title"><div><div class="eyebrow">QUALIFYING ACTIVITY VOLUME</div>';
  const coachingMarker = '<section class="card report-goal-section"><div class="section-title"><div><div class="eyebrow">MANAGER COACHING</div>';
  let completed = markup
    .replace(activityMarker, `${reportActivityPerformance(data)}${activityMarker}`)
    .replace(hourlyMarker, `<section class="report-section-grid report-journey-grid">${reportNextContactSection(data.nextContactPerformance)}${reportConversionSection(data.conversionSnapshot)}</section>${hourlyMarker}`)
    .replace(rankingMarker, `${reportLeadOverviewSection(data.leadOverview)}${rankingMarker}`);
  const coachingStart = completed.indexOf(coachingMarker);
  const coachingEnd = coachingStart >= 0 ? completed.indexOf('</section>', coachingStart) : -1;
  if (coachingStart >= 0 && coachingEnd > coachingStart) completed = `${completed.slice(0, coachingStart)}${renderManagerCoachingPanel(data)}${completed.slice(coachingEnd + '</section>'.length)}`;
  return completed;
}
const renderGoalBasedReport = renderReports;
renderReports = function renderCompletedGoalBasedReport() {
  return completeGoalReportMarkup(renderGoalBasedReport(), state.reports?.data);
};
async function openReportAgent(id, tab = 'overview') {
  state.drawer = 'report-agent';
  state.reports.detail = null;
  state.reportAgentTab = tab;
  render();
  try {
    const result = await apiFetch(`/api/reports/agents/${encodeURIComponent(id)}?${reportQueryString()}`, { cacheTtl: 0, force: true });
    state.reports.detail = result.data;
  } catch (error) {
    state.reports.detail = { error: error.message };
  }
  render();
}
window.aureumOpenReportAgent = openReportAgent;
async function downloadReport(agentId = '') {
  const exportFilters = { ...(state.reports?.filters || {}) };
  if (agentId) exportFilters.agentId = agentId;
  const response = await fetch(apiUrl('/api/reports/export'), { method: 'POST', credentials: 'include', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(exportFilters) });
  if (!response.ok) {
    const body = await response.json().catch(() => ({}));
    throw new Error(body.error?.message || body.error || 'Report download failed');
  }
  const blob = await response.blob();
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = 'aureum-sales-activity-report.csv';
  document.body.appendChild(link);
  link.click();
  link.remove();
  URL.revokeObjectURL(url);
  showToast('Sales Activity Report downloaded');
}
function ensureEnhancedReportEvents() {
  if (state.reportEventsBound) return;
  state.reportEventsBound = true;
  document.addEventListener('submit', async event => {
    const form = event.target instanceof Element ? event.target.closest('#manager-coaching-form') : null;
    if (!form) return;
    event.preventDefault();
    const values = Object.fromEntries(new FormData(form).entries());
    const agent = state.reports.data?.agents?.find(item => String(item.agentId) === String(values.agentId)) || (String(state.reports.detail?.agent?.agentId || state.reports.detail?.agent?.id || '') === String(values.agentId) ? state.reports.detail.agent : null);
    const metricMap = { overdue_follow_ups: 'overdueFollowUps', art_percent: 'responseSlaRatePercent', contact_coverage: 'contactCoveragePercent', assigned_leads: 'assignedLeads', closed_won: 'closedWonCount', not_interested: 'notInterestedCount', call: 'call', message: 'message', arrange_meeting: 'arrange_meeting', meet_client: 'meet_client', follow_ups: 'follow_ups' };
    const metricValue = agent && metricMap[values.metricKey] ? agent[metricMap[values.metricKey]] : null;
    const submit = form.querySelector('button[type="submit"]');
    if (submit) submit.disabled = true;
    try {
      await apiFetch('/api/reports/coaching-actions', { method: 'POST', cacheTtl: 0, force: true, body: JSON.stringify({ ...values, metricValue, reportSnapshotId: state.reports.data?.snapshotId || null }) });
      showToast('Coaching action saved and agent notified.');
      await loadReports(true);
    } catch (error) {
      showToast(`Unable to save coaching action: ${error.message}`);
      if (submit) submit.disabled = false;
    }
  });
  document.addEventListener('change', async event => {
    const coachingStatus = event.target instanceof Element ? event.target.closest('[data-coaching-status]') : null;
    if (coachingStatus) {
      coachingStatus.disabled = true;
      try {
        await apiFetch(`/api/reports/coaching-actions/${encodeURIComponent(coachingStatus.dataset.coachingStatus)}`, { method: 'PATCH', cacheTtl: 0, force: true, body: JSON.stringify({ status: coachingStatus.value, currentStatus: coachingStatus.dataset.currentStatus }) });
        showToast('Coaching action status updated.');
        await loadReports(true);
      } catch (error) {
        showToast(`Unable to update coaching action: ${error.message}`);
        coachingStatus.disabled = false;
      }
      return;
    }
    const target = event.target;
    if (!(target instanceof Element)) return;
    const filters = state.reports.filters;
    if (target.matches('[data-report-drawer-date-range]')) {
      filters.dateRange = target.value;
      filters.startDate = '';
      filters.endDate = '';
      if (target.value === 'custom') { render(); return; }
      await reloadOpenAgentReportDateRange();
      return;
    }
    if (target.matches('[data-report-drawer-start]')) { filters.startDate = target.value; return; }
    if (target.matches('[data-report-drawer-end]')) { filters.endDate = target.value; return; }
    if (target.matches('[data-report-date-range]')) {
      filters.dateRange = target.value;
      filters.startDate = '';
      filters.endDate = '';
      if (target.value === 'custom') { render(); return; }
    } else if (target.matches('[data-report-team]')) { filters.teamId = target.value; filters.agentId = 'all'; }
    else if (target.matches('[data-report-agent-filter]')) filters.agentId = target.value;
    else if (target.matches('[data-report-lead-status]')) filters.leadStatus = target.value;
    else if (target.matches('[data-report-lead-source]')) filters.leadSource = target.value;
    else if (target.matches('[data-report-followup-status]')) filters.followUpStatus = target.value;
    else if (target.matches('[data-report-client-type]')) filters.clientType = target.value;
    else if (target.matches('[data-report-city]')) filters.city = target.value;
    else if (target.matches('[data-report-start]')) { filters.startDate = target.value; render(); return; }
    else if (target.matches('[data-report-end]')) { filters.endDate = target.value; render(); return; }
    else return;
    loadReports(true);
  });
  document.addEventListener('click', async event => {
    const target = event.target instanceof Element ? event.target.closest('[data-report-clear-filters], [data-report-export], [data-report-apply-date], [data-report-drawer-apply-date], [data-report-sort], [data-report-overdue-agent]') : null;
    if (!target) return;
    if (target.matches('[data-report-clear-filters]')) {
      state.reports.filters = { ...SALES_REPORT_DEFAULT_FILTERS };
      state.reports.detail = null;
      loadReports(true);
      return;
    }
    if (target.matches('[data-report-apply-date]')) {
      const { startDate, endDate } = state.reports.filters;
      if (!/^\d{4}-\d{2}-\d{2}$/.test(startDate) || !/^\d{4}-\d{2}-\d{2}$/.test(endDate)) { showToast('Choose both report dates first.'); return; }
      if (endDate < startDate) { showToast('The report end date must be on or after the start date.'); return; }
      loadReports(true);
      return;
    }
    if (target.matches('[data-report-drawer-apply-date]')) {
      const { startDate, endDate } = state.reports.filters;
      if (!/^\d{4}-\d{2}-\d{2}$/.test(startDate) || !/^\d{4}-\d{2}-\d{2}$/.test(endDate)) { showToast('Choose both report dates first.'); return; }
      if (endDate < startDate) { showToast('The report end date must be on or after the start date.'); return; }
      await reloadOpenAgentReportDateRange();
      return;
    }
    if (target.matches('[data-report-sort]')) {
      const key = target.dataset.reportSort;
      state.reports.filters.sortDirection = state.reports.filters.sortBy === key && state.reports.filters.sortDirection === 'desc' ? 'asc' : 'desc';
      state.reports.filters.sortBy = key;
      loadReports(true);
      return;
    }
    if (target.matches('[data-report-overdue-agent]')) { openReportAgent(target.dataset.reportOverdueAgent, 'follow-ups'); return; }
    if (target.matches('[data-report-export]')) {
      try { await downloadReport(target.dataset.reportExportAgent || ''); }
      catch (error) { showToast(`Unable to export report: ${error.message}`); }
    }
  });
}
function reportDetailActivitySnapshot(items = []) {
  const byType = { call: 0, message: 0, arrange_meeting: 0, meet_client: 0, follow_ups: 0, unmapped: 0 };
  const byHour = Array.from({ length: 10 }, (_, index) => ({ hour: index + 11, call: 0, meeting: 0, message: 0, visit: 0, followUps: 0, total: 0 }));
  items.forEach(item => {
    const label = String(item.activityType || item.activity_type || item.action || '').toLowerCase();
    const key = /call|phone/.test(label) ? 'call' : /message|whatsapp|sms|email|catalog/.test(label) ? 'message' : /arrange|scheduled|booking/.test(label) && /meeting|follow/.test(label) ? 'arrange_meeting' : /meet client|site visit|client visit|outdoor visit|company visit|visit completed/.test(label) ? 'meet_client' : /follow.?up|payment plan/.test(label) ? 'follow_ups' : 'unmapped';
    byType[key] += 1;
    const occurredAt = new Date(item.createdAt || item.created_at || item.occurredAt || '');
    if (Number.isNaN(occurredAt.getTime())) return;
    const hour = Number(new Intl.DateTimeFormat('en-US', { timeZone: 'Asia/Karachi', hour: '2-digit', hourCycle: 'h23' }).format(occurredAt));
    const row = byHour.find(entry => entry.hour === hour);
    if (!row || key === 'unmapped') return;
    if (key === 'call') row.call += 1;
    else if (key === 'message') row.message += 1;
    else if (key === 'arrange_meeting') row.meeting += 1;
    else if (key === 'meet_client') row.visit += 1;
    else row.followUps += 1;
    row.total += 1;
  });
  return { total: items.length, byType, byHour };
}
function reportDetailSnapshot(detail = {}) {
  if (detail.snapshot) return detail.snapshot;
  const agentId = String(detail.agent?.agentId || '');
  const mainAgent = (state.reports?.data?.agents || []).find(item => String(item.agentId) === agentId) || {};
  const leads = detail.leads || [];
  const followUps = detail.followUps || [];
  const activity = reportDetailActivitySnapshot(detail.activity || []);
  const countFollowUps = status => followUps.filter(item => item.status === status).length;
  const leadOverview = {
    total: leads.length,
    New: leads.filter(item => item.status === 'New').length,
    Contacted: leads.filter(item => item.status === 'Contacted').length,
    Hot: leads.filter(item => item.status === 'Hot').length,
    'Follow-up': leads.filter(item => item.status === 'Follow-up').length,
    'Closed Won': leads.filter(item => item.status === 'Closed Won').length,
    'Not Interested': leads.filter(item => item.status === 'Not Interested').length
  };
  const nextContactPerformance = {
    total: followUps.length,
    due: countFollowUps('Pending') + countFollowUps('Contacted'),
    completed: countFollowUps('Completed'),
    overdue: countFollowUps('Overdue'),
    missed: countFollowUps('Missed'),
    rescheduled: countFollowUps('Rescheduled'),
    cancelled: countFollowUps('Cancelled'),
    completionRate: followUps.length ? Number(((countFollowUps('Completed') / followUps.length) * 100).toFixed(1)) : 0
  };
  const assigned = Number(mainAgent.assignedLeads ?? detail.overview?.assignedLeads ?? leads.length);
  const contacted = Number(mainAgent.contactedLeads ?? detail.overview?.contactedLeads ?? 0);
  return {
    activity,
    leadOverview,
    nextContactPerformance,
    conversionSnapshot: {
      assigned,
      contacted,
      closedWon: Number(mainAgent.closedWonCount ?? leadOverview['Closed Won']),
      notInterested: Number(mainAgent.notInterestedCount ?? leadOverview['Not Interested']),
      contactRate: Number(mainAgent.contactCoveragePercent || (assigned ? ((contacted / assigned) * 100).toFixed(1) : 0)),
      winRate: assigned ? Number(((Number(mainAgent.closedWonCount ?? leadOverview['Closed Won']) / assigned) * 100).toFixed(1)) : 0
    }
  };
}
function legacyReportDrawerCoaching(agentId) {
  const actions = (state.reports?.coachingActions || []).filter(item => String(item.agent_id || item.agentId || '') === String(agentId));
  if (!actions.length) return '<div class="empty-state"><strong>No manager remarks</strong>No coaching action is recorded for this agent in the current report.</div>';
  return `<div class="report-drawer-coaching">${actions.map(item => `<article><div><strong>${AureumUI.escape(item.action_text || item.actionText || '')}</strong><small>${AureumUI.escape(item.metric_key || item.metricKey || 'Report metric')} · Due ${reportDateText(item.due_date || item.dueDate)}</small></div><span class="badge badge-neutral">${AureumUI.escape(String(item.status || 'pending').replace('_', ' '))}</span></article>`).join('')}</div>`;
}
// The agent activity report owns its manager-remarks workflow.  Keep this
// drawer-specific renderer after the legacy read-only helper so the detail
// screen can save a remark without bringing the removed primary panels back.
function reportDrawerCoaching(agentId) {
  const actions = (state.reports?.coachingActions || []).filter(item => String(item.agent_id || item.agentId || '') === String(agentId));
  const canWrite = ['SUPER_ADMIN', 'SALES_MANAGER', 'PROJECT_MANAGER'].includes(state.role);
  const actionMarkup = actions.length
    ? `<div class="report-drawer-coaching">${actions.map(item => `<article><div><strong>${AureumUI.escape(item.action_text || item.actionText || '')}</strong><small>${AureumUI.escape(item.metric_key || item.metricKey || 'Report metric')} - Due ${reportDateText(item.due_date || item.dueDate)}</small><small>${item.agent_acknowledged_at ? `Acknowledged${item.agent_acknowledgement ? `: ${AureumUI.escape(item.agent_acknowledgement)}` : ''}` : 'Awaiting agent acknowledgement'}</small></div><label class="coaching-status-control">Status<select data-coaching-status="${AureumUI.escape(item.id)}" data-current-status="${AureumUI.escape(item.status || 'pending')}"><option value="pending" ${item.status === 'pending' ? 'selected' : ''}>Pending</option><option value="in_progress" ${item.status === 'in_progress' ? 'selected' : ''}>In progress</option><option value="completed" ${item.status === 'completed' ? 'selected' : ''}>Completed</option></select></label></article>`).join('')}</div>`
    : '<div class="empty-state"><strong>No manager remarks yet</strong><p>Record a specific next step for this agent and it will appear here with its due date and status.</p></div>';
  if (!canWrite) return `${actionMarkup}<div class="empty-state report-drawer-manager-readonly"><strong>Manager-only workspace</strong><p>Manager remarks are visible to permitted sales leadership only.</p></div>`;
  const metricOptions = [['overdue_follow_ups','Overdue follow-ups'],['art_percent','ART%'],['contact_coverage','Contact coverage'],['assigned_leads','Assigned leads'],['closed_won','Closed Won'],['not_interested','Not Interested'],['call','Calls'],['message','Messages'],['arrange_meeting','Arrange meeting'],['meet_client','Meet client'],['follow_ups','Follow-ups']];
  return `<form class="coaching-action-form report-drawer-coaching-form" id="manager-coaching-form" data-report-drawer-coaching><input type="hidden" name="agentId" value="${AureumUI.escape(agentId)}" /><div class="report-drawer-coaching-form-agent"><span>Sales agent</span><strong>${AureumUI.escape(state.reports?.detail?.agent?.agentName || state.reports?.detail?.agent?.full_name || 'Selected agent')}</strong></div><label>Metric<select name="metricKey" required>${metricOptions.map(([key, label]) => `<option value="${key}">${label}</option>`).join('')}</select></label><label>Priority<select name="priority"><option value="normal">Normal</option><option value="low">Low</option><option value="high">High</option><option value="urgent">Urgent</option></select></label><label>Due date<input type="date" name="dueDate" required /></label><label class="coaching-action-wide">Manager remark / action<textarea name="actionText" rows="3" maxlength="2000" required placeholder="Write a specific, measurable next step."></textarea></label><div class="report-drawer-coaching-actions"><button class="btn btn-gold btn-sm" type="submit">Save manager remark</button><small>Saved to this agent's report and sent as an in-app notification.</small></div></form>${actionMarkup}`;
}
const REPORT_DRAWER_DATE_OPTIONS = Object.freeze([['all', 'All dates'], ['today', 'Today'], ['yesterday', 'Yesterday'], ['this_week', 'This week'], ['this_month', 'This month'], ['last_month', 'Last month'], ['custom', 'Custom range']]);
function reportDrawerDateFilter() {
  const filters = state.reports?.filters || SALES_REPORT_DEFAULT_FILTERS;
  const custom = filters.dateRange === 'custom';
  return `<div class="report-drawer-date-filter"><label><small>DATE RANGE</small><select data-report-drawer-date-range aria-label="Agent activity report date range">${reportFilterOptions(REPORT_DRAWER_DATE_OPTIONS, filters.dateRange || 'this_month')}</select></label>${custom ? `<div class="report-drawer-custom-date"><label>From<input type="date" data-report-drawer-start value="${AureumUI.escape(filters.startDate || '')}" aria-label="Agent report start date" /></label><label>To<input type="date" data-report-drawer-end value="${AureumUI.escape(filters.endDate || '')}" aria-label="Agent report end date" /></label><button class="btn btn-gold btn-sm" type="button" data-report-drawer-apply-date>Apply dates</button></div>` : ''}</div>`;
}
async function reloadOpenAgentReportDateRange() {
  const detail = state.reports?.detail;
  const agentId = detail?.agent?.agentId || detail?.agent?.id || '';
  const tab = state.reportAgentTab || 'overview';
  if (!agentId) { await loadReports(true); return; }
  state.reports.detail = null;
  syncReportUrlState();
  render();
  await loadReports(true);
  if (state.drawer === 'report-agent') await openReportAgent(agentId, tab);
}
function renderCompletedReportDrawer() {
  const detail = state.reports.detail;
  if (!detail) return `<div class="drawer-backdrop" data-close-drawer></div><aside class="drawer report-drawer"><div class="drawer-header"><h2>Loading activity report</h2><button class="drawer-close" data-close-drawer>${icons.close}</button></div>${AureumUI.render.loading('Loading agent activity')}</aside>`;
  if (detail.error) return `<div class="drawer-backdrop" data-close-drawer></div><aside class="drawer report-drawer"><div class="drawer-header"><h2>Unable to load agent</h2><button class="drawer-close" data-close-drawer>${icons.close}</button></div><div class="empty-state">${AureumUI.escape(detail.error)}</div></aside>`;
  const agent = detail.agent || {};
  const agentId = agent.agentId || agent.id || '';
  const tab = state.reportAgentTab || 'overview';
  const overview = detail.overview || {};
  const snapshot = reportDetailSnapshot(detail);
  let body = '';
  if (tab === 'leads') body = reportDetailTable(['Lead', 'Phone', 'Interested in', 'Source', 'Status', 'Created', 'Next follow-up'], (detail.leads || []).map(item => [`<b>${AureumUI.escape(item.leadName || item.full_name || '-')}</b>`, AureumUI.escape(item.phone || '-'), AureumUI.escape(item.interestedIn || item.interested_in || '-'), AureumUI.escape(item.leadSource || item.lead_source || '-'), badge(item.status || 'New'), reportDateText(item.createdAt || item.created_at), AureumUI.escape(item.nextFollowUpAt || item.next_follow_up_at || '-')]));
  else if (tab === 'follow-ups') body = reportDetailTable(['Customer', 'Task', 'Due', 'Time', 'Priority', 'Status'], (detail.followUps || []).map(item => [`<b>${AureumUI.escape(item.customerName || item.customer_name || '-')}</b>`, AureumUI.escape(item.followUpType || item.follow_up_type || '-'), reportDateText(item.dueDate || item.due_date), AureumUI.escape(item.dueTime || item.due_time || '-'), badge(item.priority || 'Normal'), badge(item.status || 'Pending')]));
  else if (tab === 'customers') body = reportDetailTable(['Customer', 'Phone', 'Interested in', 'Status', 'Budget', 'Next follow-up'], (detail.customers || []).map(item => [`<b>${AureumUI.escape(item.customerName || item.full_name || '-')}</b>`, AureumUI.escape(item.phone || '-'), AureumUI.escape(item.interestedIn || item.interested_in || '-'), badge(item.customerStatus || item.customer_status || 'Active'), AureumUI.escape(String(item.budget || '-')), AureumUI.escape(item.nextFollowUpAt || item.next_follow_up_at || '-')]));
  else if (tab === 'activity') body = `<div class="timeline report-activity-timeline">${(detail.activity || []).map(item => `<div class="timeline-item"><div class="timeline-dot"></div><div><b>${AureumUI.escape(item.activityType || item.activity_type || item.action || 'Activity')}</b><div class="timeline-copy">${AureumUI.escape(item.description || item.notes || 'Recorded CRM activity')}</div><div class="timeline-time">${reportDateText(item.createdAt || item.created_at)}</div></div></div>`).join('') || '<div class="empty-state">No activity recorded for the selected period.</div>'}</div>`;
  else {
    const queued = (detail.followUps || []).filter(item => ['Pending', 'Contacted', 'Overdue', 'Missed', 'Rescheduled'].includes(item.status)).sort((left, right) => String(left.dueDate || left.due_date || '').localeCompare(String(right.dueDate || right.due_date || ''))).slice(0, 8);
    body = `<div class="report-drawer-metrics">${reportMetricCard('Assigned', snapshot.conversionSnapshot?.assigned || overview.assignedLeads || 0)}${reportMetricCard('Contacted', snapshot.conversionSnapshot?.contacted || overview.contactedLeads || 0, `${snapshot.conversionSnapshot?.contactRate || 0}% coverage`)}${reportMetricCard('Activities', snapshot.activity?.total || 0, 'Recorded source tasks', 'gold')}${reportMetricCard('Overdue', snapshot.nextContactPerformance?.overdue || overview.overdueFollowUps || 0, 'Needs attention', snapshot.nextContactPerformance?.overdue ? 'danger' : '')}${reportMetricCard('Closed Won', snapshot.conversionSnapshot?.closedWon || overview.closedDeals || 0, 'Successful outcomes', 'success')}${reportMetricCard('Not Interested', snapshot.conversionSnapshot?.notInterested || 0, 'Closed opportunity')}</div>${reportActivityPerformance(snapshot)}<section class="report-section-grid report-drawer-two">${reportNextContactSection(snapshot.nextContactPerformance)}<section class="card report-goal-section"><div class="section-title"><div><div class="eyebrow">ACTIVITY MIX</div><h3>Task distribution</h3><p>Calls, meetings, messages, visits, and follow-ups.</p></div></div><div class="report-bars">${renderActivityMix(snapshot.activity?.byType)}</div></section></section>${renderGoalHourlyActivity(snapshot.activity?.byHour || [])}<section class="card report-goal-section report-drawer-queue"><div class="section-title"><div><div class="eyebrow">NEXT CONTACT</div><h3>Next contact queue</h3><p>Customers requiring this agent's next action.</p></div><span class="badge badge-neutral">${queued.length} visible</span></div>${reportDetailTable(['Customer', 'Task', 'Due', 'Time', 'Status'], queued.map(item => [`<b>${AureumUI.escape(item.customerName || item.customer_name || '-')}</b>`, AureumUI.escape(item.followUpType || item.follow_up_type || '-'), reportDateText(item.dueDate || item.due_date), AureumUI.escape(item.dueTime || item.due_time || '-'), badge(item.status || 'Pending')]), 'No pending next-contact tasks in this period.')}</section><section class="card report-goal-section report-drawer-manager"><div class="section-title"><div><div class="eyebrow">MANAGER REMARKS</div><h3>Guidance and action plan</h3><p>Saved coaching actions visible for this sales agent.</p></div></div>${reportDrawerCoaching(agentId)}</section>`;
  }
  return `<div class="drawer-backdrop" data-close-drawer></div><aside class="drawer report-drawer report-activity-drawer"><div class="drawer-header report-activity-drawer-head"><div><div class="eyebrow">REPORTS / AGENT ACTIVITY</div><h2>${AureumUI.escape(agent.agentName || agent.full_name || 'Agent')} Activity Report</h2><p class="page-subtitle">${AureumUI.escape(agent.agentRole || agent.role || 'Sales Agent')} · ${AureumUI.escape(agent.teamName || agent.team_name || 'Unassigned')} · ${AureumUI.escape(agent.status || 'Active')}</p></div><button class="drawer-close" data-close-drawer aria-label="Close activity report">${icons.close}</button></div><div class="report-drawer-scope">${reportDrawerDateFilter()}<div><small>REPORT SCOPE</small><strong>${AureumUI.escape(state.reports.data?.scope?.label || 'Permitted scope')}</strong></div><div class="header-actions"><button class="btn btn-secondary btn-sm" data-report-export="agent_report" data-report-export-agent="${AureumUI.escape(agentId)}">Download CSV</button></div></div><div class="tabs report-drawer-tabs">${['overview', 'leads', 'follow-ups', 'customers', 'activity'].map(item => `<button class="tab ${tab === item ? 'active' : ''}" data-report-tab="${item}">${item === 'follow-ups' ? 'Follow-ups' : item[0].toUpperCase() + item.slice(1)}</button>`).join('')}</div><div class="drawer-section report-drawer-body">${body}</div></aside>`;
}
renderReportDrawer = renderCompletedReportDrawer;
/* MODULE_8_USERS_ACCESS_RUNTIME */
state.users = state.users || { loading: false, loaded: false, error: '', items: [], teams: [], detail: null, filters: { search: '', role: 'All', status: 'All', inviteStatus: 'All', teamId: 'All', activityStatus: 'All' }, drawer: '' };
state.account = state.account || { loading: false, error: '', data: null };
// Keep only the just-issued credential in memory, outside cached user records and browser storage.
let userTemporaryAccess = null;
let userTemporaryAccessRevision = 0;
function clearUserTemporaryAccess() {
  userTemporaryAccess = null;
  userTemporaryAccessRevision += 1;
  const field = document.querySelector('#temporary-access-password');
  if (field) { field.value = ''; field.removeAttribute('value'); }
}
function renderUserPasswordField(name, label, autocomplete = 'new-password') {
  const id = `password-${name}`;
  return `<div class="form-field"><label for="${id}">${label}</label><div class="password-input-control"><input id="${id}" name="${name}" type="password" required autocomplete="${autocomplete}" /><button type="button" class="btn btn-secondary btn-sm" data-password-toggle="${id}" aria-controls="${id}" aria-pressed="false" aria-label="Show ${label.toLowerCase()}">Show</button></div></div>`;
}
function renderUserResetPasswordDrawer() {
  const item = state.users.detail?.user || {};
  return `<div class="drawer-backdrop" data-user-close></div><aside class="drawer user-drawer" aria-labelledby="reset-access-title"><div class="drawer-header"><div><div class="eyebrow">User access</div><h2 id="reset-access-title">Reset temporary password</h2><p class="page-subtitle">Help ${userText(item.fullName || 'this user')} sign in again.</p></div><button class="drawer-close" data-user-close aria-label="Close">${icons.close}</button></div><div class="user-form"><div class="password-policy">The current password is private and cannot be viewed. Generating a temporary password replaces it immediately. The user must choose a new, private password at their next sign-in.</div><p>You'll be able to show and copy the temporary password once, then share it securely with <strong>${userText(item.email || '')}</strong>.</p><p>This reset is recorded in the user's audit log. No email is sent by this action.</p><form id="user-reset-password-form"><div role="alert" data-reset-password-error></div><div class="drawer-actions"><button type="button" class="btn btn-secondary" data-user-close>Cancel</button><button type="submit" class="btn btn-gold">Generate temporary password</button></div></form></div></aside>`;
}
function renderUserTemporaryAccessDrawer() {
  const access = userTemporaryAccess;
  if (!access || access.scope !== portalSessionKey()) {
    clearUserTemporaryAccess();
    return `<div class="drawer-backdrop" data-user-close></div><aside class="drawer user-drawer"><div class="user-form"><h2>Temporary password no longer visible</h2><p>Generate another temporary password if the user needs help signing in.</p><button class="btn btn-secondary" data-user-close>Close</button></div></aside>`;
  }
  return `<div class="drawer-backdrop" data-user-close></div><aside class="drawer user-drawer" aria-labelledby="temporary-access-title"><div class="drawer-header"><div><div class="eyebrow">Share securely</div><h2 id="temporary-access-title">Temporary password ready</h2><p class="page-subtitle">${userText(access.fullName)} · ${userText(access.email)}</p></div><button class="drawer-close" data-user-close aria-label="Close">${icons.close}</button></div><div class="user-form"><div class="password-policy">This password is available only in this view. Copy it before closing. The user must change it at their next sign-in; their chosen password will remain private.</div><div class="form-field"><label for="temporary-access-password">Temporary password</label><div class="password-input-control"><input id="temporary-access-password" type="password" readonly autocomplete="off" spellcheck="false" value="${userText(access.temporaryPassword)}" /><button type="button" class="btn btn-secondary btn-sm" data-password-toggle="temporary-access-password" aria-controls="temporary-access-password" aria-pressed="false" aria-label="Show temporary password">Show</button></div></div><button class="btn btn-secondary" type="button" data-temporary-password-copy>Copy temporary password</button><div class="user-detail-section"><small>Expires</small><p>${userDate(access.expiresAt)}</p><small>Sign-in email</small><p>${userText(access.email)}</p></div><p>No email was sent. Share these login details securely with the user.</p><div class="drawer-actions"><button class="btn btn-gold" type="button" data-user-close>Done — close password</button></div></div></aside>`;
}
document.addEventListener('click', async event => {
  if (!(event.target instanceof Element)) return;
  if (event.target.closest('[data-user-close], [data-user-action], [data-screen], [data-logout]')) clearUserTemporaryAccess();
  const toggle = event.target.closest('[data-password-toggle]');
  if (toggle) {
    const field = document.getElementById(toggle.dataset.passwordToggle);
    if (!field) return;
    const show = field.type === 'password';
    field.type = show ? 'text' : 'password';
    toggle.textContent = show ? 'Hide' : 'Show';
    toggle.setAttribute('aria-pressed', String(show));
    const label = field.labels?.[0]?.textContent || 'password';
    toggle.setAttribute('aria-label', `${show ? 'Hide' : 'Show'} ${label.toLowerCase()}`);
  }
  if (event.target.closest('[data-temporary-password-copy]')) {
    const field = document.querySelector('#temporary-access-password');
    if (!field?.value || userTemporaryAccess?.scope !== portalSessionKey()) return;
    try { await navigator.clipboard.writeText(field.value); showToast('Temporary password copied. Share it securely.'); }
    catch { field.focus(); field.select(); showToast('Select the temporary password and copy it with Ctrl+C.'); }
  }
}, true);
document.addEventListener('submit', async event => {
  const form = event.target;
  if (!(form instanceof HTMLFormElement) || form.id !== 'user-reset-password-form') return;
  event.preventDefault();
  const id = state.users.detail?.user?.id;
  const submit = form.querySelector('[type="submit"]');
  if (!id || submit.disabled) return;
  const scope = portalSessionKey();
  const revision = ++userTemporaryAccessRevision;
  submit.disabled = true;
  submit.textContent = 'Generating…';
  try {
    const result = await apiFetch(`/api/users/${encodeURIComponent(id)}/reset-password`, { method: 'POST', body: '{}' });
    // Do not reveal a late response after closing the dialog or switching accounts.
    if (revision !== userTemporaryAccessRevision || scope !== portalSessionKey() || state.drawer !== 'user-reset-password' || state.users.detail?.user?.id !== id) return;
    userTemporaryAccess = { ...result.credentials, fullName: result.user.fullName, scope };
    state.users.detail = { user: result.user };
    state.drawer = 'user-temporary-access';
    render();
    await loadUsers(true);
  } catch (error) {
    const message = form.querySelector('[data-reset-password-error]');
    if (message) message.textContent = error.message;
  } finally {
    submit.disabled = false;
    submit.textContent = 'Generate temporary password';
  }
});
window.addEventListener('pagehide', clearUserTemporaryAccess);
window.addEventListener('popstate', clearUserTemporaryAccess);
function userText(value) { return AureumUI.escape(String(value ?? '')); }
function userDate(value) { if (!value) return 'Not available'; const date = new Date(value); return Number.isNaN(date.getTime()) ? 'Not available' : (window.AureumPreferences?.formatDateTime ? window.AureumPreferences.formatDateTime(date) : new Intl.DateTimeFormat('en-GB', { timeZone: 'Asia/Karachi', dateStyle: 'medium', timeStyle: 'short' }).format(date)); }
function userRoleLabel(value) { return ({ super_admin: 'Super Admin', sales_manager: 'Sales Manager', sales_agent: 'Sales Executive', hr: 'HR', project_manager: 'Project Manager' })[value] || value || '—'; }
function userBadge(value) { return badge(value || 'Not available'); }
function userInitialsFor(item) { return String(item?.fullName || item?.full_name || 'Aureum').split(' ').map(part => part[0]).slice(0, 2).join('').toUpperCase(); }
function userEmailSuggestion(value) { return window.AureumUserEmail?.derive?.(value) || ''; }
function userMetric(label, value, copy, tone = '') { return `<div class="user-metric ${tone}"><span>${userText(label)}</span><strong>${userText(value)}</strong><small>${userText(copy)}</small></div>`; }
function renderUsers() {
  const users = Array.isArray(state.users.items) ? state.users.items : [];
  const teams = Array.isArray(state.users.teams) ? state.users.teams : [];
  const filters = state.users.filters || {};
  const hasStatus = (item, status) => String(item.status || '').toLowerCase() === status;
  const total = users.length;
  const active = users.filter(item => hasStatus(item, 'active')).length;
  const pending = users.filter(item => hasStatus(item, 'pending')).length;
  const inactive = users.filter(item => ['inactive', 'suspended'].includes(String(item.status || '').toLowerCase())).length;
  const hrUsers = users.filter(item => item.role === 'hr').length;
  const salesExecutives = users.filter(item => item.role === 'sales_agent').length;
  const roleOptions = [['All', 'All roles'], ['super_admin', 'Super Admin'], ['sales_manager', 'Sales Manager'], ['sales_agent', 'Sales Executive'], ['hr', 'HR'], ['project_manager', 'Project Manager']];
  const statusOptions = [['All', 'All statuses'], ['Active', 'Active'], ['Pending', 'Pending'], ['Inactive', 'Inactive'], ['Suspended', 'Suspended']];
  const inviteOptions = [['All', 'All invitations'], ['Pending', 'Pending'], ['Sent', 'Sent'], ['Accepted', 'Accepted'], ['Not Sent', 'Not sent']];
  const selectOptions = (options, selected) => options.map(([value, label]) => `<option value="${userText(value)}" ${selected === value ? 'selected' : ''}>${userText(label)}</option>`).join('');
  const table = users.length ? `<div class="table-wrap users-table-wrap"><table><thead><tr><th>User</th><th>Role</th><th>Team</th><th>Status</th><th>Invitation</th><th>Activity</th><th>Created</th><th>Action</th></tr></thead><tbody>${users.map(item => {
    const status = item.status || 'Not available';
    const activity = item.activityStatus || 'Offline';
    const activityClass = String(activity).toLowerCase() === 'online' ? 'online' : String(activity).toLowerCase() === 'away' ? 'away' : 'offline';
    return `<tr><td>${person(userText(item.fullName || item.full_name || 'User'), userText(userInitialsFor(item)), `${userText(item.email || 'No email')} · ${userText(item.phone || 'No phone')}`)}</td><td>${userBadge(userRoleLabel(item.role))}</td><td>${userText(item.teamName || 'Unassigned')}</td><td>${userBadge(status)}</td><td>${userBadge(item.inviteStatus || 'Not sent')}</td><td><span class="user-activity"><i class="presence-dot ${activityClass}"></i>${userText(activity)}</span><small>${userDate(item.lastActivityAt)}</small></td><td>${userDate(item.createdAt)}</td><td><button class="table-action" data-user-action="view" data-user-id="${userText(item.id)}">View ${icons.arrow}</button></td></tr>`;
  }).join('')}</tbody></table></div>` : `<div class="user-empty-state"><div><strong>No users match these filters.</strong><p>Try clearing a filter or add a new user.</p><button class="btn btn-secondary btn-sm" data-users-clear>Clear filters</button></div></div>`;
  const content = !state.users.loaded || (state.users.loading && !users.length)
    ? AureumUI.render.loading('Loading users')
    : state.users.error && !users.length
      ? AureumUI.render.error('Unable to load users', state.users.error, '<button class="btn btn-secondary btn-sm" data-users-reload>Retry</button>')
      : table;
  return pageHeader('People and permissions', 'Users', 'Manage user accounts, roles, access, and activity from one secure workspace.', '<button class="btn btn-gold" data-user-create>+ Add user</button>')
    + `<section class="user-summary-grid">${userMetric('Total users', total, isSalesManagerScopeRole(state.role) ? 'Team scope' : 'Company scope', 'gold')}${userMetric('Active users', active, 'Can sign in', 'success')}${userMetric('Pending users', pending, 'Need activation')}${userMetric('Inactive users', inactive, 'Access disabled')}${userMetric('HR users', hrUsers, 'People operations')}${userMetric('Sales Executives', salesExecutives, 'Sales workspace')}</section><section class="card users-table-card"><div class="user-filter-bar"><div class="search-box">${icons.search}<input data-users-search value="${userText(filters.search || '')}" placeholder="Search name, phone, email" aria-label="Search users" /></div><select data-users-role aria-label="Filter users by role">${selectOptions(roleOptions, filters.role || 'All')}</select><select data-users-status aria-label="Filter users by status">${selectOptions(statusOptions, filters.status || 'All')}</select><select data-users-invite aria-label="Filter users by invitation status">${selectOptions(inviteOptions, filters.inviteStatus || 'All')}</select><select data-users-team aria-label="Filter users by team"><option value="All">All teams</option>${teams.map(team => `<option value="${userText(team.id)}" ${filters.teamId === team.id ? 'selected' : ''}>${userText(team.name)}</option>`).join('')}</select><button class="btn btn-secondary btn-sm" data-users-reload>Refresh</button></div>${content}</section>`;
}
function userQuery() { const filters = state.users.filters || {}; return new URLSearchParams(Object.entries(filters).filter(([key, value]) => value && value !== 'All' && !(key === 'search' && !String(value).trim()))).toString(); }
async function loadUsers(force = false, focusSnapshot = null, fromSearchDebounce = false) { if (!state.authUser || !['SUPER_ADMIN', 'SALES_MANAGER', 'PROJECT_MANAGER'].includes(state.role)) return; const pendingSnapshot = focusSnapshot || state.users.searchFocusSnapshot || null; state.users.searchFocusSnapshot = null; if (pendingSnapshot && !fromSearchDebounce) { window.clearTimeout(state.users.searchTimer); state.users.searchTimer = window.setTimeout(() => loadUsers(false, pendingSnapshot, true), 250); return; } const requestToken = (state.users.requestToken || 0) + 1; state.users.requestToken = requestToken; const snapshot = pendingSnapshot || AureumSearch.capture('[data-users-search]'); state.users = { ...state.users, loading: true, error: '' }; render(); AureumSearch.restore('[data-users-search]', snapshot); try { const result = await apiFetch(`/api/users?${userQuery()}`, { cacheTtl: 2 * 60 * 1000, force }); if (requestToken !== state.users.requestToken) return; state.users = { ...state.users, loading: false, loaded: true, error: '', items: result.data || [], teams: result.teams || [] }; } catch (error) { if (requestToken !== state.users.requestToken) return; state.users = { ...state.users, loading: false, loaded: true, error: error.message, items: state.users.items || [], teams: state.users.teams || [] }; } render(); AureumSearch.restore('[data-users-search]', snapshot); }
async function loadAgents(force = false) {
  if (!state.authUser || !['SUPER_ADMIN', 'SALES_MANAGER', 'PROJECT_MANAGER'].includes(state.role)) return;
  state.agents = { ...state.agents, loading: true, error: '' };
  render();
  try {
    const query = new URLSearchParams();
    const dateBounds = window.AureumDateFilter?.query(state.agentDateRange || 'all', state.agentStartDate || '', state.agentEndDate || '');
    if (dateBounds) { query.set('dateFrom', dateBounds.start); query.set('dateTo', dateBounds.end); }
    const result = await apiFetch(`/api/agents${query.toString() ? `?${query}` : ''}`, { cacheTtl: 2 * 60 * 1000, force });
    state.agents = { ...state.agents, loading: false, error: '', items: result.data || [] };
  } catch (error) {
    state.agents = { ...state.agents, loading: false, error: error.message, items: state.agents.items || [] };
  }
  render();
}
async function loadUserDetail(id) { state.users.detail = null; state.drawer = 'user-detail'; render(); try { const result = await apiFetch(`/api/users/${id}`); state.users.detail = result; } catch (error) { state.users.detail = { error: error.message }; } render(); }
async function loadAccount() { if (!state.authUser) return; state.account = { ...state.account, loading: true, error: '' }; render(); try { const result = await apiFetch('/api/account/me'); state.account = { loading: false, error: '', data: result.user }; } catch (error) { state.account = { loading: false, error: error.message, data: null }; } render(); }
const USER_SCREEN_OPTIONS = [
  ['dashboard', 'Dashboard', 'Daily CRM overview and alerts'],
  ['leads', 'All Leads', 'Company lead list and lead records'],
  ['my-leads', 'My Leads', 'Assigned lead workspace'],
  ['meta-inbox', 'Meta Intake', 'Meta lead review and intake'],
  ['add-lead', 'Add New Lead', 'Create manual CRM leads'],
  ['customers', 'Customers', 'Customer records and activity'],
  ['follow-ups', 'Follow-ups', 'Follow-up queue and actions'],
  ['tasks', 'Tasks', 'Tasks and work assignments'],
  ['team-chat', 'Team Chat', 'Internal collaboration'],
  ['reports', 'Reports', 'Performance reports and exports'],
  ['goals', 'Goals', 'Goal tracking and progress updates'],
  ['users', 'Users', 'Role-protected user management and team access'],
  ['my-account', 'My Account', 'Personal profile and security'],
  ['company-data', 'Company-wide data', 'See records across the company, not only assigned work']
];
const USER_MANAGEMENT_ROLES = Object.freeze(['super_admin', 'sales_manager', 'project_manager']);
function canGrantUsersScreen(item) { return USER_MANAGEMENT_ROLES.includes(String(item?.role || '').toLowerCase()); }
function renderUserScreenOption(id, label, copy, selected, item) {
  const roleProtected = id === 'users';
  const enabled = !roleProtected;
  const checked = roleProtected ? canGrantUsersScreen(item) : selected.has(id);
  const hint = roleProtected && !enabled ? ' title="Only authorized managers can access Users"' : '';
  return `<label class="user-check full${enabled ? '' : ' is-disabled'}"><input type="checkbox" name="screenAccess" value="${id}" ${checked ? 'checked' : ''}${enabled ? '' : ' disabled'}${hint} /><span><b>${userText(label)}</b><small>${userText(copy)}${roleProtected ? ` ${enabled ? 'Access follows the user-management role.' : 'This user role cannot access this screen.'}` : ''}</small></span></label>`;
}
state.goals = state.goals || { loading: false, loaded: false, error: '', items: [], people: [], peopleLoaded: false, editing: null };
function configuredScreens(item) { return Array.isArray(item?.screenAccess) ? item.screenAccess : Array.isArray(item?.screen_access) ? item.screen_access : []; }
function screenCount(item) { return configuredScreens(item).filter(value => value !== 'company-data').length; }
function hasCompanyData(item) { return configuredScreens(item).includes('company-data'); }
function renderAccessControl() {
  const items = Array.isArray(state.users.items) ? state.users.items : [];
  const content = !state.users.loaded || (state.users.loading && !items.length)
    ? AureumUI.render.loading('Loading user access')
    : state.users.error && !items.length
      ? AureumUI.render.error('Unable to load access controls', state.users.error, '<button class="btn btn-secondary btn-sm" data-users-reload>Retry</button>')
      : `<div class="table-wrap users-table-wrap"><table><thead><tr><th>User</th><th>Role</th><th>Visible screens</th><th>Data scope</th><th>Action</th></tr></thead><tbody>${items.map(item => {
        const editable = item.role !== 'super_admin';
        return `<tr><td>${person(userText(item.fullName || item.full_name || 'User'), userText(userInitialsFor(item)), userText(item.email || ''))}</td><td>${userBadge(userRoleLabel(item.role))}</td><td><b>${screenCount(item)} screens</b><br /><small>${configuredScreens(item).filter(value => value !== 'company-data').map(value => userText(USER_SCREEN_OPTIONS.find(option => option[0] === value)?.[1] || value)).join(', ') || 'No operational screens'}</small></td><td>${hasCompanyData(item) ? userBadge('Company-wide') : userBadge('Assigned scope')}</td><td>${editable ? `<button class="table-action" data-user-action="screen-access" data-user-id="${userText(item.id)}">Configure ${icons.arrow}</button>` : '<small>Always full access</small>'}</td></tr>`;
      }).join('')}</tbody></table></div>`;
  return pageHeader('Super Admin workspace', 'Access Control', 'Choose which CRM screens each user can open. Administrative access continues to follow each person’s role.', '<button class="btn btn-secondary" data-users-reload>Refresh users</button>')
    + `<section class="user-summary-grid">${userMetric('Managed users', items.filter(item => item.role !== 'super_admin').length, 'Can receive screen access', 'gold')}${userMetric('Company data access', items.filter(hasCompanyData).length, 'Broad reporting and records')}${userMetric('Goal access', items.filter(item => configuredScreens(item).includes('goals')).length, 'Can view Goals')}</section><section class="card users-table-card">${content}</section>`;
}
function renderUserScreenAccessDrawer() {
  const item = state.users.detail?.user || {};
  const selected = new Set(configuredScreens(item));
  const options = USER_SCREEN_OPTIONS.filter(([id]) => id !== 'team-chat' || window.__AUREUM_TEAM_COMMUNICATION_ENABLED__ !== false).map(([id, label, copy]) => renderUserScreenOption(id, label, copy, selected, item)).join('');
  return `<div class="drawer-backdrop" data-user-close></div><aside class="drawer user-drawer"><div class="drawer-header"><div><div class="eyebrow">Super Admin control</div><h2>Screen access</h2><p class="page-subtitle">Choose what ${userText(item.fullName || 'this user')} can open in the CRM.</p></div><button class="drawer-close" data-user-close>${icons.close}</button></div><form id="user-screen-access-form" class="user-form"><div class="password-policy">Users, Settings, and Access Control remain role-protected and cannot be granted from this panel.</div><div class="form-grid">${options}</div><div class="drawer-actions"><button type="button" class="btn btn-secondary" data-user-close>Cancel</button><button type="submit" class="btn btn-gold">Save screen access</button></div></form></aside>`;
}
function goalStatusLabel(status) { return ({ active: 'Active', at_risk: 'At risk', complete: 'Complete', paused: 'Paused', cancelled: 'Cancelled' })[String(status || '').toLowerCase()] || 'Active'; }
function goalStatusBadge(status) { return userBadge(goalStatusLabel(status)); }
function goalProgress(item) { const target = Number(item.targetValue || 0); const current = Number(item.currentValue || 0); return target > 0 ? Math.min(100, Math.round((current / target) * 100)) : 0; }
function canManageGoals() { return Boolean(state.authUser?.companyDataAccess || state.role === 'SUPER_ADMIN'); }
async function loadGoals(force = false) {
  if (!state.authUser || !canAccess('goals')) return;
  state.goals = { ...state.goals, loading: true, error: '' };
  if (state.screen === 'goals') render();
  try {
    const result = await apiFetch('/api/goals', { cacheTtl: 30000, force });
    state.goals = { ...state.goals, loading: false, loaded: true, error: '', items: result.data || [] };
  } catch (error) {
    state.goals = { ...state.goals, loading: false, loaded: true, error: error.message, items: state.goals.items || [] };
  }
  if (state.screen === 'goals') render();
}
async function loadGoalPeople(force = false) {
  if (!canManageGoals() || state.goals.peopleLoaded && !force) return;
  try {
    const result = await apiFetch('/api/goals/people', { cacheTtl: 60000, force });
    state.goals = { ...state.goals, people: result.data || [], peopleLoaded: true };
  } catch (_) { state.goals = { ...state.goals, people: [], peopleLoaded: true }; }
}
function renderGoals() {
  const items = Array.isArray(state.goals.items) ? state.goals.items : [];
  const active = items.filter(item => item.status === 'active').length;
  const atRisk = items.filter(item => item.status === 'at_risk').length;
  const complete = items.filter(item => item.status === 'complete' || goalProgress(item) >= 100).length;
  const actions = canManageGoals() ? '<button class="btn btn-gold" data-goal-create>+ Create goal</button>' : '';
  const content = state.goals.loading && !items.length
    ? AureumUI.render.loading('Loading goals')
    : state.goals.error && !items.length
      ? AureumUI.render.error('Unable to load goals', state.goals.error, '<button class="btn btn-secondary btn-sm" data-goals-refresh>Retry</button>')
      : items.length ? `<section class="goal-list">${items.map(item => {
        const progress = goalProgress(item);
        const action = canManageGoals() ? `<button class="btn btn-secondary btn-sm" data-goal-edit="${userText(item.id)}">Update</button>` : '';
        return `<article class="card goal-card"><div class="section-title"><div><div class="eyebrow">${userText(item.metric || 'Goal')}</div><h3>${userText(item.title)}</h3><p class="page-subtitle">${userText(item.description || 'No description added.')}</p></div><div>${goalStatusBadge(item.status)} ${action}</div></div><div class="goal-progress" aria-label="${progress}% complete"><div class="goal-progress-track"><span style="width:${progress}%"></span></div><b>${progress}%</b></div><div class="user-detail-grid"><div><small>Progress</small><b>${userText(item.currentValue)} / ${userText(item.targetValue)}</b></div><div><small>Owner</small><b>${userText(item.assignedToName || 'Unassigned')}</b></div><div><small>Due date</small><b>${item.dueDate ? userText(item.dueDate) : 'Not set'}</b></div></div></article>`;
      }).join('')}</section>` : `<section class="card empty-state"><h2>No goals yet</h2><p>Create the first measurable goal for the team.</p>${canManageGoals() ? '<button class="btn btn-gold" data-goal-create>Create goal</button>' : ''}</section>`;
  return pageHeader('Performance and accountability', 'Goals', 'Set targets, assign ownership, and keep progress visible to the team.', actions)
    + `<section class="user-summary-grid">${userMetric('Active goals', active, 'Currently being worked', 'gold')}${userMetric('At risk', atRisk, 'Need attention')}${userMetric('Complete', complete, 'Target reached')}</section>${content}`;
}
function renderGoalDrawer() {
  const editing = state.goals.editing;
  const item = editing || { title: '', description: '', metric: 'Completed tasks', targetValue: '', currentValue: 0, status: 'active', startDate: '', dueDate: '', assignedTo: state.authUser?.id || '' };
  const people = state.goals.people || [];
  const peopleOptions = people.length ? `<div class="form-field"><label>Owner</label><select name="assignedTo">${people.map(person => `<option value="${userText(person.id)}" ${item.assignedTo === person.id ? 'selected' : ''}>${userText(person.fullName)}</option>`).join('')}</select></div>` : '<input type="hidden" name="assignedTo" />';
  return `<div class="drawer-backdrop" data-goal-close></div><aside class="drawer user-drawer"><div class="drawer-header"><div><div class="eyebrow">Goal workspace</div><h2>${editing ? 'Update goal' : 'Create goal'}</h2><p class="page-subtitle">Use a measurable target so progress is clear for everyone.</p></div><button class="drawer-close" data-goal-close>${icons.close}</button></div><form id="goal-form" class="user-form"><div class="form-grid"><div class="form-field full"><label>Goal title</label><input name="title" required maxlength="160" value="${userText(item.title)}" placeholder="e.g. Complete HR onboarding for new hires" /></div><div class="form-field full"><label>Description</label><textarea name="description" rows="3" placeholder="What does success look like?">${userText(item.description)}</textarea></div><div class="form-field"><label>Metric</label><input name="metric" required value="${userText(item.metric)}" placeholder="e.g. Completed onboarding" /></div>${peopleOptions}<div class="form-field"><label>Target value</label><input name="targetValue" type="number" min="1" step="0.01" required value="${userText(item.targetValue)}" /></div><div class="form-field"><label>Current value</label><input name="currentValue" type="number" min="0" step="0.01" value="${userText(item.currentValue)}" /></div><div class="form-field"><label>Status</label><select name="status">${['active', 'at_risk', 'complete', 'paused', 'cancelled'].map(status => `<option value="${status}" ${item.status === status ? 'selected' : ''}>${goalStatusLabel(status)}</option>`).join('')}</select></div><div class="form-field"><label>Start date</label><input name="startDate" type="date" value="${userText(item.startDate || '')}" /></div><div class="form-field"><label>Due date</label><input name="dueDate" type="date" value="${userText(item.dueDate || '')}" /></div></div><div class="drawer-actions"><button type="button" class="btn btn-secondary" data-goal-close>Cancel</button><button type="submit" class="btn btn-gold">${editing ? 'Save goal' : 'Create goal'}</button></div></form></aside>`;
}
function userRoleOptions(selected = 'sales_agent') { const options = [['sales_manager', 'Sales Manager'], ['sales_agent', 'Sales Executive']]; if (state.role === 'SUPER_ADMIN' || ['hr', 'project_manager'].includes(selected)) options.push(['hr', 'HR'], ['project_manager', 'Project Manager']); return options.map(([value, label]) => `<option value="${value}" ${selected === value ? 'selected' : ''}>${label}</option>`).join(''); }
function userTeamOptions(selected = '') { return `<option value="">Unassigned</option>${(state.users.teams || []).map(team => `<option value="${userText(team.id)}" ${selected === team.id ? 'selected' : ''}>${userText(team.name)}</option>`).join('')}`; }
function renderUserForm(mode, item = {}) { const edit = mode === 'edit'; return `<form id="${edit ? 'user-edit-form' : 'user-create-form'}" class="user-form"><div class="form-grid"><div class="form-field full"><label>Full name</label><input name="fullName" required value="${userText(item.fullName || '')}" placeholder="e.g. Noor Fatima" /></div><div class="form-field"><label>Email</label><input name="email" type="email" ${edit ? 'readonly' : 'required'} value="${userText(item.email || '')}" placeholder="name@aureum.com" /></div><div class="form-field"><label>Phone</label><input name="phone" value="${userText(item.phone || '')}" placeholder="03xx-xxxxxxx" /></div><div class="form-field"><label>Role</label><select name="role" ${isSalesManagerScopeRole(state.role) ? 'disabled' : ''}>${userRoleOptions(item.role || 'sales_agent')}</select></div><div class="form-field"><label>Team</label><select name="teamId" ${isSalesManagerScopeRole(state.role) ? 'disabled' : ''}>${userTeamOptions(item.teamId || '')}</select></div><div class="form-field"><label>Status</label><select name="status"><option ${item.status === 'Pending' ? 'selected' : ''}>Pending</option><option ${item.status === 'Active' || !item.status ? 'selected' : ''}>Active</option><option ${item.status === 'Inactive' ? 'selected' : ''}>Inactive</option><option ${item.status === 'Suspended' ? 'selected' : ''}>Suspended</option></select></div>${!edit ? '<div class="form-field full"><label>Temporary password <small>(optional)</small></label><input name="temporaryPassword" placeholder="Generated securely when empty" /></div><label class="user-check full"><input type="checkbox" name="sendAccessEmail" checked /> Send access email</label><label class="user-check full"><input type="checkbox" name="requirePasswordChangeOnFirstLogin" checked /> Require password change on first login</label>' : ''}</div><div class="drawer-actions"><button type="button" class="btn btn-secondary" data-user-close>Cancel</button><button type="submit" class="btn btn-gold">${edit ? 'Save changes' : 'Create user'}</button></div></form>`; }
function renderUserPasswordDrawer() { const item = state.users.detail?.user || {}; return `<div class="drawer-backdrop" data-user-close></div><aside class="drawer user-drawer"><div class="drawer-header"><div><div class="eyebrow">Access management</div><h2>Change password</h2><p class="page-subtitle">Set a new password for ${userText(item.fullName || 'this user')}.</p></div><button class="drawer-close" data-user-close>${icons.close}</button></div><form id="user-password-form" class="user-form"><div class="password-policy">Use at least 8 characters with uppercase, lowercase, number, and special character.</div><div class="form-field"><label>New password</label><input name="newPassword" type="password" required minlength="8" autocomplete="new-password" /></div><div class="form-field"><label>Confirm new password</label><input name="confirmPassword" type="password" required minlength="8" autocomplete="new-password" /></div><div class="drawer-actions"><button type="button" class="btn btn-secondary" data-user-close>Cancel</button><button type="submit" class="btn btn-gold">Change password</button></div></form></aside>`; }
function renderUserDrawer() { if (state.drawer === 'user-screen-access') return renderUserScreenAccessDrawer(); if (state.drawer === 'user-reset-password') return renderUserResetPasswordDrawer(); if (state.drawer === 'user-temporary-access') return renderUserTemporaryAccessDrawer(); if (state.drawer === 'user-password') return renderUserPasswordDrawer(); if (state.drawer === 'user-create') return `<div class="drawer-backdrop" data-user-close></div><aside class="drawer user-drawer"><div class="drawer-header"><div><div class="eyebrow">Access management</div><h2>Add new user</h2><p class="page-subtitle">Create a scoped CRM account with controlled access.</p></div><button class="drawer-close" data-user-close>${icons.close}</button></div>${renderUserForm('create')}</aside>`; if (state.drawer === 'user-edit') { const detail = state.users.detail?.user || {}; return `<div class="drawer-backdrop" data-user-close></div><aside class="drawer user-drawer"><div class="drawer-header"><div><div class="eyebrow">User profile</div><h2>Edit user</h2></div><button class="drawer-close" data-user-close>${icons.close}</button></div>${renderUserForm('edit', detail)}</aside>`; } const detail = state.users.detail; if (!detail) return `<div class="drawer-backdrop" data-user-close></div><aside class="drawer user-drawer"><h2>Loading user…</h2><button class="drawer-close" data-user-close>${icons.close}</button><div class="empty-state">Loading profile and audit history…</div></aside>`; if (detail.error) return `<div class="drawer-backdrop" data-user-close></div><aside class="drawer user-drawer"><div class="drawer-header"><h2>Unable to load user</h2><button class="drawer-close" data-user-close>${icons.close}</button></div><div class="empty-state">${userText(detail.error)}</div></aside>`; const item = detail.user; const audit = (detail.auditLogs || []).map(log => `<div class="user-audit-row"><b>${userText(log.action)}</b><span>${userText(log.description)}</span><small>${userDate(log.createdAt)}</small></div>`).join('') || '<div class="empty-state">No audit logs yet.</div>'; const active = item.status === 'Active'; const deleteAction = item.canDelete ? `<button class="btn btn-danger btn-sm" data-user-action="delete" data-user-id="${userText(item.id)}">Delete user</button>` : ''; const passwordAction = item.role !== 'super_admin' ? `<button class="btn btn-secondary btn-sm" data-user-action="change-password" data-user-id="${userText(item.id)}">Change password</button>` : ''; return `<div class="drawer-backdrop" data-user-close></div><aside class="drawer user-drawer"><div class="drawer-header"><div class="user-drawer-identity"><div class="person-avatar">${userInitialsFor(item)}</div><div><div class="eyebrow">User detail</div><h2>${userText(item.fullName)}</h2><p class="page-subtitle">${userText(item.roleLabel)} · ${userText(item.teamName || 'Unassigned')}</p><div class="user-badges">${userBadge(item.status)} ${userBadge(item.inviteStatus)}</div></div></div><button class="drawer-close" data-user-close>${icons.close}</button></div><div class="user-detail-actions"><button class="btn btn-secondary btn-sm" data-user-action="edit" data-user-id="${userText(item.id)}">Edit user</button><button class="btn btn-secondary btn-sm" data-user-action="send" data-user-id="${userText(item.id)}">Send access email</button>${passwordAction}<button class="btn btn-secondary btn-sm" data-user-action="reset" data-user-id="${userText(item.id)}">Reset temporary password</button><button class="btn btn-secondary btn-sm" data-user-action="toggle" data-user-id="${userText(item.id)}">${active ? 'Deactivate' : 'Activate'}</button>${deleteAction}</div><section class="user-detail-section"><h3>Profile</h3><div class="user-detail-grid"><div><small>Email</small><b>${userText(item.email)}</b></div><div><small>Phone</small><b>${userText(item.phone || 'Not provided')}</b></div><div><small>Role</small><b>${userText(item.roleLabel)}</b></div><div><small>Team</small><b>${userText(item.teamName || 'Unassigned')}</b></div></div></section><section class="user-detail-section"><h3>Access</h3><p class="page-subtitle">Passwords are private. Reset a temporary password to help this user sign in; only the newly issued password can be shown.</p><div class="user-detail-grid"><div><small>Invite status</small><b>${userText(item.inviteStatus)}</b></div><div><small>Access email sent</small><b>${userDate(item.accessEmailSentAt)}</b></div><div><small>Temporary password expires</small><b>${userDate(item.temporaryPasswordExpiresAt)}</b></div><div><small>Must change password</small><b>${item.mustChangePassword ? 'Required' : 'Complete'}</b></div><div><small>Last login</small><b>${userDate(item.lastLoginAt)}</b></div><div><small>Last activity</small><b>${userDate(item.lastActivityAt)}</b></div></div></section><section class="user-detail-section"><h3>Audit log</h3><div class="user-audit-list">${audit}</div></section></aside>`; }
function renderMyAccount() { const item = state.account.data || state.authUser || {}; return pageHeader('Personal workspace', 'My Account', 'Keep your profile, password, and login activity current.', '<button class="btn btn-secondary" data-screen="change-password">Change password</button>') + `<section class="account-grid"><div class="card account-card"><div class="section-title"><div><div class="eyebrow">Profile information</div><h3>Your CRM identity</h3></div><span class="badge badge-neutral">${userText(userRoleLabel(item.role))}</span></div>${state.account.loading ? '<div class="empty-state">Loading account profile…</div>' : `<form id="account-profile-form"><div class="form-grid"><div class="form-field full"><label>Full name</label><input name="fullName" required value="${userText(item.fullName || item.full_name || '')}" /></div><div class="form-field"><label>Email <small>(read-only)</small></label><input value="${userText(item.email || '')}" readonly /></div><div class="form-field"><label>Phone</label><input name="phone" value="${userText(item.phone || '')}" /></div></div><button class="btn btn-gold" type="submit">Save profile</button></form>`}</div><div class="card account-card"><div class="section-title"><div><div class="eyebrow">Security</div><h3>Account status</h3></div></div><div class="account-security-list"><div><span>Status</span><b>${userBadge(item.status || 'Active')}</b></div><div><span>Last login</span><b>${userDate(item.lastLoginAt || item.last_login_at)}</b></div><div><span>Last activity</span><b>${userDate(item.lastActivityAt || item.last_activity_at)}</b></div><div><span>Team</span><b>${userText(item.teamName || 'Leadership')}</b></div></div><button class="btn btn-secondary" data-screen="change-password">Update password</button></div></section>`; }
function renderChangePassword() { return pageHeader('Personal security', 'Change Password', 'Use a strong password to protect your Aureum CRM account.', '') + `<section class="card account-password-card"><div class="eyebrow">Required security step</div><h2>Set a new password</h2><p class="page-subtitle">Minimum 8 characters with uppercase, lowercase, number, and special character.</p><form id="change-password-form">${renderUserPasswordField("currentPassword", "Current password", "current-password")}${renderUserPasswordField("newPassword", "New password", "new-password")}${renderUserPasswordField("confirmPassword", "Confirm new password", "new-password")}<div class="password-policy">Your new password must not match the current temporary password.</div><div class="drawer-actions"><button class="btn btn-secondary" type="button" data-screen="my-account">Cancel</button><button class="btn btn-gold" type="submit">Update password</button></div></form></section>`; }
function renderDrawer() { return renderProtectedDrawer(() => { if (['user-detail', 'user-create', 'user-edit', 'user-password', 'user-reset-password', 'user-temporary-access', 'user-screen-access'].includes(state.drawer)) return renderUserDrawer(); if (state.drawer === 'goal-form') return renderGoalDrawer(); if (state.drawer === 'customer') return window.renderCustomerDrawer ? window.renderCustomerDrawer() : renderCustomerDrawer(); if (state.drawer === 'followup' || state.drawer === 'create-followup') return window.renderFollowupDrawer ? window.renderFollowupDrawer() : renderFollowupDrawer(); if (state.drawer === 'lead') return window.renderLeadDrawer ? window.renderLeadDrawer() : renderLeadDrawer(); if (state.drawer === 'report-agent') return renderReportDrawer(); if (state.drawer === 'agent') return renderAgentDrawer(); if (state.drawer === 'create-agent') return renderAgentForm(); return legacyRenderDrawer(); }); }
  function navigate(screen) { state.mobileSidebarOpen = false; if (screen === 'team-chat' && window.__AUREUM_TEAM_COMMUNICATION_ENABLED__ === false) screen = 'dashboard'; if (routePaths[screen]) window.history.pushState({}, '', routePaths[screen]); if (!canAccess(screen)) { state.drawer = null; state.deniedPath = screen; state.screen = 'unauthorized'; } else { state.drawer = null; state.screen = screen; if (screen === 'team-chat' && window.matchMedia?.('(max-width: 620px)').matches) { state.chatSidebarOpen = true; state.chatRightInfoOpen = false; } } render(); if (screen === 'agents' || screen === 'access-control') loadUsers(); if (screen === 'add-lead' || screen === 'leads') window.loadLeadAgents?.(); if (screen === 'my-account') loadAccount(); if (screen === 'dashboard') loadDashboard(); if (screen === 'leads') loadLeads(false); if (screen === 'my-leads') loadLeads(true); if (screen === 'customers') loadCustomers(); if (screen === 'follow-ups') loadFollowups(); if (screen === 'tasks') loadTasks(); if (screen === 'team-chat') loadChat(); if (screen === 'reports') loadReports(); if (screen === 'goals') loadGoals(); }
function render() { if (!state.ready) { app.innerHTML = '<div class="loading-screen"><div class="brand-mark">A</div><div>Loading Aureum CRM…</div></div>'; return; } if (state.startupError) { app.innerHTML = renderPortalStartupError(); return; } if (!state.authUser || state.screen === 'login') { app.innerHTML = renderLogin(); bind(); return; } if (state.authUser.must_change_password && state.screen !== 'change-password') { state.screen = 'change-password'; window.history.replaceState({}, '', routePaths['change-password']); } if (state.screen !== 'unauthorized' && !canAccess(state.screen)) { state.deniedPath = state.screen; state.screen = 'unauthorized'; } if (state.screen === 'unauthorized') { app.innerHTML = layout(renderAccessDenied()); bind(); return; } const content = renderPortalContent(); app.innerHTML = layout(content); bind(); ensureUsersEvents(); if (typeof ensureUserEmailAutofill === 'function') ensureUserEmailAutofill(); }
function userActionTarget(id) { return (state.users.items || []).find(item => item.id === id) || state.users.detail?.user; }
async function handleUserAction(action, id) { const item = userActionTarget(id); if (!item) return; if (action === 'view') { await loadUserDetail(id); return; } if (action === 'edit') { await loadUserDetail(id); state.drawer = 'user-edit'; render(); return; } if (action === 'screen-access') { if (state.role !== 'SUPER_ADMIN' || item.role === 'super_admin') return; await loadUserDetail(id); if (state.users.detail?.user?.id !== id) return; state.drawer = 'user-screen-access'; render(); return; } if (action === 'reset') { await loadUserDetail(id); if (state.users.detail?.user?.id !== id) return; state.drawer = 'user-reset-password'; render(); return; } if (action === 'change-password') { await loadUserDetail(id); state.drawer = 'user-password'; render(); return; } if (action === 'report') { window.history.pushState({}, '', `/reports?agentId=${encodeURIComponent(id)}`); state.screen = 'reports'; render(); loadReports(); return; } if (action === 'message') { navigate('team-chat'); return; } if (action === 'toggle') { const next = item.status === 'Active' ? 'Inactive' : 'Active'; if (next === 'Inactive' && !window.confirm(`Deactivate ${item.fullName}? Open leads will move to Unassigned, active follow-ups will stay with the team manager, and all history will be preserved.`)) return; try { const result = await apiFetch(`/api/users/${id}/status`, { method: 'PATCH', body: JSON.stringify({ status: next }) }); const moved = result.data || result.user || {}; showToast(next === 'Active' ? 'User activated.' : `User deactivated. ${moved.reassignedLeadCount || 0} lead(s) moved to Unassigned.`); await loadUsers(); if (state.drawer) await loadUserDetail(id); } catch (error) { showToast(error.message); } return; } if (action === 'delete') { if (!item.canDelete || !window.confirm(`Delete ${item.fullName}? This removes their CRM access.`)) return; try { await apiFetch(`/api/users/${id}`, { method: 'DELETE' }); state.drawer = null; showToast('User deleted and access revoked.'); await loadUsers(); } catch (error) { showToast(error.message); } return; } if (['send', 'resend', 'reset'].includes(action)) { try { const endpoint = action === 'send' ? 'send-access-email' : action === 'resend' ? 'resend-access-email' : 'reset-password'; const result = await apiFetch(`/api/users/${id}/${endpoint}`, { method: 'POST', body: JSON.stringify({ sendAccessEmail: true, requirePasswordChangeOnFirstLogin: true }) }); showToast(result.email?.message || 'Access email sent successfully.'); await loadUsers(); if (state.drawer) await loadUserDetail(id); } catch (error) { showToast(error.message); } } }
document.addEventListener('click', async event => {
  const target = event.target instanceof Element ? event.target.closest('[data-goal-create], [data-goal-edit], [data-goal-close], [data-goals-refresh]') : null;
  if (!target) return;
  if (target.matches('[data-goal-close]')) { state.drawer = null; state.goals.editing = null; render(); return; }
  if (target.matches('[data-goals-refresh]')) { loadGoals(true); return; }
  if (target.matches('[data-goal-create]')) { await loadGoalPeople(); state.goals.editing = null; state.drawer = 'goal-form'; render(); return; }
  if (target.matches('[data-goal-edit]')) { await loadGoalPeople(); state.goals.editing = (state.goals.items || []).find(item => item.id === target.dataset.goalEdit) || null; state.drawer = 'goal-form'; render(); }
});
document.addEventListener('submit', async event => {
  const form = event.target;
  if (!(form instanceof HTMLFormElement)) return;
  if (form.id === 'user-screen-access-form') {
    event.preventDefault();
    const id = state.users.detail?.user?.id;
    if (!id) return;
    const screenAccess = new FormData(form).getAll('screenAccess');
    if (!screenAccess.length) { showToast('Choose at least one screen before saving access.'); return; }
    try {
      await apiFetch(`/api/users/${encodeURIComponent(id)}/screen-access`, { method: 'PATCH', body: JSON.stringify({ screenAccess }) });
      showToast('Screen access saved. The new workspace is ready at the user’s next refresh.');
      await loadUsers(true); await loadUserDetail(id); state.drawer = 'user-screen-access'; render();
    } catch (error) { showToast(error.message); }
    return;
  }
  if (form.id === 'goal-form') {
    event.preventDefault();
    const data = Object.fromEntries(new FormData(form).entries());
    const editing = state.goals.editing;
    try {
      await apiFetch(editing ? `/api/goals/${encodeURIComponent(editing.id)}` : '/api/goals', { method: editing ? 'PATCH' : 'POST', body: JSON.stringify({ ...data, targetValue: Number(data.targetValue), currentValue: Number(data.currentValue || 0) }) });
      state.drawer = null; state.goals.editing = null; showToast(editing ? 'Goal updated.' : 'Goal created.'); await loadGoals(true);
    } catch (error) { showToast(error.message); }
  }
});
function ensureUserEmailAutofill() { const decorate = () => { const emailField = document.querySelector('#user-create-form input[name="email"]'); const field = emailField?.closest('.form-field'); const label = field?.querySelector('label'); if (label && !label.dataset.emailHintAdded) { label.dataset.emailHintAdded = 'true'; label.insertAdjacentHTML('beforeend', ' <small>Auto-filled from first name</small>'); } }; if (!state.userEmailAutofillBound) { state.userEmailAutofillBound = true; document.addEventListener('input', event => { const target = event.target; if (!(target instanceof Element) || !target.matches('#user-create-form input[name="fullName"], #user-create-form input[name="email"]')) return; const form = target.closest('#user-create-form'); const nameField = form?.querySelector('input[name="fullName"]'); const emailField = form?.querySelector('input[name="email"]'); if (!nameField || !emailField) return; if (target.matches('input[name="email"]')) { emailField.dataset.manuallyEdited = 'true'; return; } if (!emailField.dataset.manuallyEdited) emailField.value = userEmailSuggestion(nameField.value); }); } decorate(); }
document.addEventListener('input', event => { if (event.target instanceof Element && event.target.matches('[data-users-search]')) state.users.searchFocusSnapshot = AureumSearch.capture(event.target); }, true);
function ensureUsersEvents() { if (state.usersEventsBound) return; state.usersEventsBound = true; document.addEventListener('click', async event => { const target = event.target instanceof Element ? event.target.closest('[data-user-create], [data-user-close], [data-user-action], [data-users-reload], [data-users-clear]') : null; if (!target) return; if (target.matches('[data-user-create]')) { state.drawer = 'user-create'; render(); return; } if (target.matches('[data-user-close]')) { state.drawer = null; render(); return; } if (target.matches('[data-users-reload]')) { loadUsers(true); return; } if (target.matches('[data-users-clear]')) { state.users.filters = { search: '', role: 'All', status: 'All', inviteStatus: 'All', teamId: 'All', activityStatus: 'All' }; loadUsers(); return; } if (target.matches('[data-user-action]')) await handleUserAction(target.dataset.userAction, target.dataset.userId); }); document.addEventListener('input', event => { if (event.target instanceof Element && event.target.matches('[data-users-search]')) { state.users.filters.search = event.target.value; loadUsers(); } }); document.addEventListener('change', event => { const target = event.target; if (!(target instanceof Element)) return; const map = { '[data-users-role]': 'role', '[data-users-status]': 'status', '[data-users-invite]': 'inviteStatus', '[data-users-team]': 'teamId' }; const key = Object.keys(map).find(selector => target.matches(selector)); if (key) { state.users.filters[map[key]] = target.value; loadUsers(); } }); document.addEventListener('submit', async event => { if (event.defaultPrevented) return; const form = event.target; if (!(form instanceof HTMLFormElement)) return; if (form.id === 'user-create-form') { event.preventDefault(); const data = Object.fromEntries(new FormData(form).entries()); try { await apiFetch('/api/users', { method: 'POST', body: JSON.stringify({ ...data, sendAccessEmail: data.sendAccessEmail === 'on', requirePasswordChangeOnFirstLogin: data.requirePasswordChangeOnFirstLogin === 'on' }) }); state.drawer = null; showToast('User created and access email sent successfully.'); await loadUsers(); } catch (error) { showToast(error.message); } } if (form.id === 'user-edit-form') { event.preventDefault(); const data = Object.fromEntries(new FormData(form).entries()); try { await apiFetch(`/api/users/${state.users.detail.user.id}`, { method: 'PATCH', body: JSON.stringify(data) }); state.drawer = null; showToast('User profile updated.'); await loadUsers(); } catch (error) { showToast(error.message); } } if (form.id === 'user-password-form') { event.preventDefault(); const data = Object.fromEntries(new FormData(form).entries()); const id = state.users.detail?.user?.id; if (!id) return; try { const result = await apiFetch(`/api/users/${id}/change-password`, { method: 'POST', body: JSON.stringify(data) }); state.drawer = 'user-detail'; showToast(result.message || 'Password changed successfully.'); await loadUsers(); await loadUserDetail(id); } catch (error) { showToast(error.message); } } if (form.id === 'account-profile-form') { event.preventDefault(); const data = Object.fromEntries(new FormData(form).entries()); try { const result = await apiFetch('/api/account/me', { method: 'PATCH', body: JSON.stringify(data) }); state.authUser = { ...state.authUser, ...result.user }; state.account.data = result.user; showToast('Profile updated successfully.'); render(); } catch (error) { showToast(error.message); } } if (form.id === 'change-password-form') { event.preventDefault(); const data = Object.fromEntries(new FormData(form).entries()); try { const result = await apiFetch('/api/account/change-password', { method: 'POST', body: JSON.stringify(data) }); state.authUser = { ...state.authUser, ...result.user, must_change_password: false, mustChangePassword: false }; showToast(result.message); state.screen = 'dashboard'; window.history.pushState({}, '', '/dashboard'); render(); loadDashboard(); } catch (error) { showToast(error.message); } } }); }
/* MODULE_6_ENHANCED_RUNTIME */
async function boot() { await window.aureumFinalBoot(); if (state.authUser && state.screen === 'team-chat') loadChat(); if (state.authUser && state.screen === 'reports') loadReports(); if (state.authUser && ['agents', 'access-control'].includes(state.screen)) loadUsers(); if (state.authUser && state.screen === 'tasks') loadTasks(); if (state.authUser && state.screen === 'goals') loadGoals(); }
boot();
