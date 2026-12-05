(function () {
  'use strict';
  var activeTab = 'comments';
  var token;
  var status = document.getElementById('admin-status');

  async function request(url, options) {
    var response = await fetch(url, options);
    var data = await response.json();
    if (response.status === 401) {
      window.location.replace('/');
      throw new Error('请先登录');
    }
    if (!response.ok) throw new Error(data.error || data.message || 'HTTP ' + response.status);
    return data;
  }
  function report(error) {
    status.textContent = error.message || '请求失败';
  }

  function escapeHtml(value) {
    return String(value == null ? '' : value).replace(/[&<>"]/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c];
    });
  }
  function formatTime(iso) {
    try {
      var d = new Date(iso);
      var pad = function (n) { return String(n).padStart(2, '0'); };
      return d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-' + pad(d.getDate()) + ' ' + pad(d.getHours()) + ':' + pad(d.getMinutes());
    } catch (e) { return ''; }
  }
  function pageLabel(page) {
    try { return decodeURIComponent(page || ''); } catch (e) { return page || ''; }
  }

  async function loadComments() {
    var box = document.getElementById('comment-list');
    var data = await request('/api/admin/comments');
    var list = (data && data.comments) || [];
    document.getElementById('comment-count').textContent = list.length ? list.length + ' 条' : '';
    if (!list.length) { box.innerHTML = '<p class="empty">还没有评论</p>'; return; }
    box.innerHTML = list.map(function (item) {
      return '<div class="row" data-id="' + escapeHtml(item.id) + '">' +
        '<div class="row-head"><strong class="row-name">' + escapeHtml(item.name) + '</strong>' +
        '<span class="row-meta">' + formatTime(item.createdAt) + ' · ▲ ' + (item.likes ? item.likes.length : 0) + '</span>' +
        '<span class="row-page">' + escapeHtml(pageLabel(item.page)) + '</span></div>' +
        '<p class="row-body">' + escapeHtml(item.content) + '</p>' +
        '<div class="row-actions"><button class="btn danger" data-delete-comment="' + escapeHtml(item.id) + '">删除</button></div></div>';
    }).join('');
  }

  async function loadSubmissions() {
    var box = document.getElementById('submission-list');
    var data = await request('/api/admin/submissions');
    var list = (data && data.submissions) || [];
    document.getElementById('submission-count').textContent = list.length ? list.length + ' 条' : '';
    if (!list.length) { box.innerHTML = '<p class="empty">还没有补充申请</p>'; return; }
    box.innerHTML = list.map(function (item) {
      var status = item.status || 'pending';
      return '<div class="row" data-id="' + escapeHtml(item.id) + '">' +
        '<div class="row-head"><strong class="row-name">' + escapeHtml(item.title || '（未指定文档）') + '</strong>' +
        '<span class="tag ' + escapeHtml(status) + '">' + ({ pending: '待处理', approved: '已采纳', rejected: '已忽略' }[status] || status) + '</span>' +
        '<span class="row-meta">' + formatTime(item.createdAt) + '</span>' +
        '<span class="row-page">' + escapeHtml(pageLabel(item.page)) + '</span></div>' +
        '<p class="row-body">' + escapeHtml(item.content) + '</p>' +
        (item.contact ? '<p class="row-meta">联系方式：' + escapeHtml(item.contact) + '</p>' : '') +
        '<div class="row-actions">' +
        '<button class="btn ok" data-status="approved" data-id="' + escapeHtml(item.id) + '">采纳</button>' +
        '<button class="btn" data-status="pending" data-id="' + escapeHtml(item.id) + '">待处理</button>' +
        '<button class="btn danger" data-status="rejected" data-id="' + escapeHtml(item.id) + '">忽略</button>' +
        '</div></div>';
    }).join('');
  }

  document.querySelectorAll('.tab').forEach(function (tab) {
    tab.addEventListener('click', function () {
      activeTab = tab.getAttribute('data-tab');
      document.querySelectorAll('.tab').forEach(function (t) { t.classList.toggle('is-active', t === tab); });
      document.getElementById('panel-comments').hidden = activeTab !== 'comments';
      document.getElementById('panel-submissions').hidden = activeTab !== 'submissions';
      status.textContent = '';
      (activeTab === 'comments' ? loadComments() : loadSubmissions()).catch(report);
    });
  });

  document.getElementById('comment-list').addEventListener('click', async function (event) {
    var button = event.target.closest('[data-delete-comment]');
    if (!button) return;
    if (!confirm('确定删除这条评论？')) return;
    if (!token) return;
    status.textContent = '';
    try {
      await request('/api/admin/comments?id=' + encodeURIComponent(button.getAttribute('data-delete-comment')), {
        method: 'DELETE', headers: { 'x-article-studio-token': token },
      });
      await loadComments();
    } catch (error) { report(error); }
  });

  document.getElementById('submission-list').addEventListener('click', async function (event) {
    var button = event.target.closest('[data-status]');
    if (!button) return;
    if (!token) return;
    status.textContent = '';
    try {
      await request('/api/admin/submissions/status', {
        method: 'POST', headers: { 'content-type': 'application/json', 'x-article-studio-token': token },
        body: JSON.stringify({ id: button.getAttribute('data-id'), status: button.getAttribute('data-status') }),
      });
      await loadSubmissions();
    } catch (error) { report(error); }
  });

  request('/api/config').then(function (config) {
    if (config.authenticated === false) { window.location.replace('/'); return; }
    token = config.token;
    return loadComments();
  }).catch(report);
})();
