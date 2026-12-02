// @ts-nocheck (código de navegador; o tsconfig do servidor não tem a lib DOM)
// Página provisória: estado, contadores e feed. Sem script inline (CSP).
(function () {
  var agents = new Map();
  var tasks = new Map();
  var feed = [];
  var delay = 500;

  function $(id) { return document.getElementById(id); }

  function line(e) {
    var t = new Date(e.ts).toLocaleTimeString('pt-BR');
    var who = e.agent || 'principal';
    var what = e.tool ? e.kind + ' ' + e.tool : e.kind;
    var target = e.target ? ' ' + e.target : '';
    return t + '  ' + who + '  ' + what + target;
  }

  function render() {
    var active = 0;
    tasks.forEach(function (t) { if (t.status === 'running') active++; });
    $('planets').textContent = String(agents.size);
    $('active').textContent = String(active);
    var list = $('feed');
    list.textContent = '';
    feed.slice(-20).reverse().forEach(function (e) {
      var li = document.createElement('li');
      li.textContent = line(e);
      list.appendChild(li);
    });
    $('empty').hidden = feed.length > 0 || agents.size > 0;
  }

  function setLive(on) {
    var c = $('conn');
    c.textContent = on ? 'ao vivo' : 'reconectando';
    c.className = on ? 'live' : '';
  }

  function merge(msg) {
    (msg.agents || []).forEach(function (a) { agents.set(a.name, a); });
    (msg.tasks || []).forEach(function (t) { tasks.set(t.id, t); });
  }

  function connect() {
    var ws = new WebSocket('ws://' + location.host + '/stream');
    ws.onopen = function () { delay = 500; setLive(true); };
    ws.onmessage = function (m) {
      var msg;
      try { msg = JSON.parse(m.data); } catch (e) { return; }
      if (msg.type === 'hello') {
        agents.clear(); tasks.clear();
        merge(msg.snapshot);
        feed = msg.snapshot.feed.slice();
        $('banner').hidden = !msg.snapshot.simulate;
      } else if (msg.type === 'event') {
        merge(msg);
        feed.push(msg.event);
        if (feed.length > 100) feed.shift();
        ws.send(JSON.stringify({ type: 'ack', uid: msg.event.uid, renderedAt: Date.now() }));
      } else if (msg.type === 'update') {
        merge(msg);
      }
      render();
    };
    ws.onclose = function () {
      setLive(false);
      setTimeout(connect, delay);
      delay = Math.min(delay * 2, 10000);
    };
    ws.onerror = function () { ws.close(); };
  }

  render();
  connect();
})();
