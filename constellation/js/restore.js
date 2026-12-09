// "Closed chats": reopen Claude Code chats that were closed, e.g. by a PC restart.
(() => {
  const $ = (id) => document.getElementById(id);
  const box = $('chats-box'), list = $('chats-list'), note = $('chats-note');
  const el = (tag, text, cls) => Object.assign(document.createElement(tag), { textContent: text, className: cls || '' });

  const button = (label, ids) => {
    const b = el('button', label, 'pill');
    b.onclick = async () => {
      b.disabled = true; note.textContent = 'Opening…';
      try {
        const r = await fetch('/reopen', { method: 'POST', body: JSON.stringify(ids) });
        const j = await r.json();
        if (!r.ok) throw new Error(j.error);
        note.textContent = `Opened ${j.opened} in Windows Terminal.`;
      } catch (e) { note.textContent = `Couldn't reopen. ${e.message}`; b.disabled = false; }
    };
    return b;
  };

  async function load() {
    list.replaceChildren(); note.textContent = 'Looking…';
    try {
      const rows = await (await fetch('/sessions')).json();
      note.textContent = rows.length ? '' : 'No closed chats from the last 7 days.';
      for (const g of new Set(rows.map((r) => r.group))) {
        const chats = rows.filter((r) => r.group === g);
        // only the latest group starts open, so a week of chats stays short
        const group = el('details', '');
        group.open = g === rows[0].group;
        const head = el('summary', '', 'chats-head');
        head.append(el('span', `${new Date(chats[0].seen * 1000).toLocaleString([], { weekday: 'short', hour: '2-digit', minute: '2-digit' })} · ${chats.length} chat${chats.length > 1 ? 's' : ''}`));
        if (chats.length > 1) head.append(button('Reopen all', chats.map((c) => c.id)));
        group.append(head);
        list.append(group);
        for (const c of chats) {
          const row = el('div', '', 'chats-row');
          row.append(el('span', `${c.name || 'Unnamed chat'} · ${c.cwd.split('/').pop()}`), button('Reopen', [c.id]));
          group.append(row);
        }
      }
    } catch { note.textContent = "The list didn't load. The local server may need restarting."; }
  }

  $('chats').onclick = () => { box.showModal(); load(); };
  $('chats-close').onclick = () => box.close();
  // keep the map's keyboard shortcuts from firing behind the dialog
  box.addEventListener('keydown', (e) => e.stopPropagation());
})();
