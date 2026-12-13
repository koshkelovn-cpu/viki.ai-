/**
 * VoiceCall — a click on the orb starts a live conversation with VIKI, a second
 * click ends it. The hint under the orb invites the click and then shows the
 * state of the call.
 *
 * The microphone is requested first, so a refusal costs no paid session. Then a
 * token comes from the backend (CONFIG.voice.tokenUrl, the API keys never reach
 * the page) and the page joins a LiveKit room, where the agent answers.
 * The LiveKit client loads on the first click only.
 */
const VoiceCall = (() => {
  let clientLoad = null;
  function loadClient(src) {
    if (window.LivekitClient) return Promise.resolve();
    if (!clientLoad) {
      clientLoad = new Promise((resolve, reject) => {
        const s = document.createElement('script');
        s.src = src;
        s.onload = resolve;
        s.onerror = () => { clientLoad = null; reject(new Error('client script')); };
        document.head.appendChild(s);
      });
    }
    return clientLoad;
  }

  function create(button, hint, core, cfg) {
    const text = hint.querySelector('[data-voice-text]');
    let state = 'idle', attempt = 0, room = null, micTrack = null, audioEls = [];
    let waitTimer = 0, callTimer = 0, resetTimer = 0;

    function show(next, message) {
      state = next;
      core.classList.toggle('is-call-connecting', next === 'connecting');
      core.classList.toggle('is-call-live', next === 'listening' || next === 'speaking');
      core.classList.toggle('is-call-speaking', next === 'speaking');
      hint.classList.toggle('is-idle', next === 'idle');
      button.setAttribute('aria-pressed', String(next !== 'idle' && next !== 'failed'));
      button.setAttribute('aria-label', next === 'idle' || next === 'failed' ? cfg.text.startLabel : cfg.text.endLabel);
      text.textContent = message;
    }

    function cleanUp() {
      attempt++;
      clearTimeout(waitTimer); clearTimeout(callTimer); clearTimeout(resetTimer);
      if (micTrack) { micTrack.stop(); micTrack = null; }
      audioEls.forEach((el) => el.remove());
      audioEls = [];
      if (room) { const r = room; room = null; r.disconnect(); }
    }

    function end() { cleanUp(); show('idle', cfg.text.idle); }

    function fail(message) {
      cleanUp();
      show('failed', message);
      resetTimer = setTimeout(() => show('idle', cfg.text.idle), cfg.messageMs);
    }

    function joinEvents(r, LK) {
      r.on(LK.RoomEvent.TrackSubscribed, (track) => {
        if (track.kind !== 'audio') return;
        const el = track.attach();
        el.hidden = true;
        document.body.appendChild(el);
        audioEls.push(el);
        clearTimeout(waitTimer);
        if (state === 'connecting') show('listening', cfg.text.listening);
      });
      // the agent publishes its own state; audio levels would miss most of a long reply
      r.on(LK.RoomEvent.ParticipantAttributesChanged, (changed, participant) => {
        const agentState = changed['lk.agent.state'];
        if (participant.isLocal || !agentState || (state !== 'listening' && state !== 'speaking')) return;
        if (agentState === 'speaking') show('speaking', cfg.text.speaking);
        else show('listening', cfg.text.listening);
      });
      r.on(LK.RoomEvent.ParticipantDisconnected, () => { if (room === r) end(); });
      r.on(LK.RoomEvent.Disconnected, () => { if (room === r) end(); });
    }

    async function start() {
      cleanUp();
      const id = attempt;
      show('connecting', cfg.text.connecting);
      let step = 'network';
      try {
        await loadClient(cfg.clientScript);
        const LK = window.LivekitClient;
        step = 'mic';
        const mic = await LK.createLocalAudioTrack({ echoCancellation: true, noiseSuppression: true, autoGainControl: true });
        if (id !== attempt) { mic.stop(); return; }
        micTrack = mic;
        step = 'network';
        const res = await fetch(cfg.tokenUrl, { method: 'POST' });
        if (res.status === 429) { fail(cfg.text.busy); return; }
        if (!res.ok) throw new Error(`token ${res.status}`);
        const { url, token } = await res.json();
        if (id !== attempt) return;
        const r = new LK.Room();
        room = r;
        joinEvents(r, LK);
        waitTimer = setTimeout(() => fail(cfg.text.error), cfg.agentWaitMs);
        await r.connect(url, token);
        if (id !== attempt) return;
        r.startAudio().catch(() => {});   // never awaited: without a fresh click it may not settle
        await r.localParticipant.publishTrack(mic);
        callTimer = setTimeout(end, cfg.maxCallMs);
      } catch (e) {
        if (id !== attempt) return;
        console.warn('VoiceCall:', e);
        fail(step === 'mic' ? cfg.text.micDenied : cfg.text.error);
      }
    }

    const toggle = () => { if (state === 'idle' || state === 'failed') start(); else end(); };

    return {
      init() {
        show('idle', cfg.text.idle);
        button.addEventListener('click', toggle);
        hint.addEventListener('click', toggle);
        window.addEventListener('pagehide', cleanUp);
      },
    };
  }

  return { create };
})();
