import { useEffect, useMemo, useRef, useState } from "react";
import Arena, {
  animateAttack,
  animateLetter,
  animatePhase,
  previewAllMoves,
  previewKnockdown,
  arenaBus,
} from "./Arena";
import {
  ATTACK_MOVES,
  MOVES,
  getMoveName,
  type AttackMove,
} from "../shared/moves";
import { BattleClient } from "./client";
import VersusIntro from "./VersusIntro";
import TitleMenu from "./TitleMenu";
import ExMeter from "./ExMeter";
import {
  FIGHTERS,
  normalizeFighter,
  EX_MAX,
  fighterName,
  accuracy,
  wpm,
  type Fighter,
  type GameEvent,
  type Snapshot,
} from "../shared/game";
import { readLocal, saveMatch, writeLocal, type History } from "./storage";
import { playSound, playCombatSound } from "./audio";

const TAGS: Record<Fighter, string> = {
  kurapika: "CHAIN OF FOCUS",
  "scythe-warrior": "REAP THE RHYTHM",
  gaban: "TWIN AXE LEGEND",
  "chainsaw-fighter": "FULL THROTTLE",
  "spiked-club-fighter": "HEAVY HITTER",
};
export default function App() {
  const client = useRef<BattleClient | null>(null);
  if (!client.current) client.current = new BattleClient();
  const game = client.current;
  const [titleMenu, setTitleMenu] = useState(
    () => !new URLSearchParams(location.search).has("room"),
  );
  const [practiceStep, setPracticeStep] = useState<"player" | "bot" | "ready">(
    "player",
  );
  const [botFighter, setBotFighter] = useState<Fighter>("scythe-warrior");
  const [state, setState] = useState<Snapshot>(game.state),
    [fighter, setFighter] = useState<Fighter>(() =>
      normalizeFighter(readLocal<unknown>("fighter", null)),
    ),
    [name, setName] = useState<string>(() => readLocal("name", "Challenger")),
    [mode, setMode] = useState<"practice" | "friends">(() =>
      new URLSearchParams(location.search).has("room") ? "friends" : "practice",
    ),
    [botSpeed, setBotSpeed] = useState(35),
    [status, setStatus] = useState("local"),
    [sound, setSound] = useState(() => readLocal("sound", true)),
    [modal, setModal] = useState<"rules" | "history" | "profile" | null>(null),
    [toast, setToast] = useState(""),
    [busy, setBusy] = useState(false),
    [arenaReady, setArenaReady] = useState(false),
    [previewMove, setPreviewMove] = useState<AttackMove | "knockdown" | null>(
      null,
    ),
    [code, setCode] = useState(
      () => new URLSearchParams(location.search).get("room") ?? "",
    ),
    [buffer, setBuffer] = useState(""),
    [wordIndex, setWordIndex] = useState(0),
    [clock, setClock] = useState(Date.now()),
    [comboFlash, setComboFlash] = useState("");
  const dialog = useRef<HTMLElement>(null);
  const input = useRef<HTMLInputElement>(null),
    round = useRef(0),
    seq = useRef(0),
    typed = useRef(""),
    typedStreak = useRef(0),
    index = useRef(0),
    soundRef = useRef(sound),
    seen = useRef(new Set<string>()),
    reconnecting = useRef(false),
    toastTimer = useRef<ReturnType<typeof setTimeout>>(undefined);
  soundRef.current = sound;
  useEffect(() => {
    void document.fonts.load('16px "Press Start 2P"').catch(() => {});
  }, []);
  function notify(message: string) {
    setToast(message);
    clearTimeout(toastTimer.current);
    toastTimer.current = setTimeout(() => setToast(""), 5000);
  }
  useEffect(() => {
    game.onState = (s) => {
      if (s.round !== round.current || reconnecting.current) {
        const p = s.players.find((p) => p.id === game.me);
        round.current = s.round;
        seq.current = p?.lastSeq ?? 0;
        typed.current = p?.buffer ?? "";
        typedStreak.current = p?.clean ?? 0;
        index.current = p?.wordIndex ?? 0;
        setBuffer(typed.current);
        setWordIndex(index.current);
        setPreviewMove(null);
        reconnecting.current = false;
        arenaBus.dispatchEvent(new Event("reset"));
        if (s.phase === "roundEnd" || s.phase === "matchEnd")
          animatePhase(
            s.phase,
            s.winner ? (s.winner === game.me ? 0 : 1) : null,
          );
      }
      setState(s);
    };
    // Resubscribe to the current snapshot after Strict Mode / live reload cleanup.
    setState(game.state);
    game.onEvent = (event: GameEvent) => {
      if (seen.current.has(event.id)) return;
      seen.current.add(event.id);
      if (seen.current.size > 2000) seen.current.clear();
      if (event.type === "letter" && event.playerId !== game.me)
        animateLetter(1, event.combo ?? 0);
      if (event.type === "attack") {
        animateAttack(event.playerId === game.me ? 0 : 1, event);
        if (event.playerId === game.me && event.move === "finisher") {
          setComboFlash("EX SPECIAL");
          setTimeout(() => setComboFlash(""), 1000);
        }
      }
      if (event.type === "phase" && event.phase) {
        animatePhase(
          event.phase,
          event.winnerId ? (event.winnerId === game.me ? 0 : 1) : null,
        );
        if (event.phase === "fighting") playSound("start", soundRef.current);
      }
    };
    game.onStatus = (s) => {
      setStatus(s);
      if (s === "reconnecting") reconnecting.current = true;
    };
    game.onError = notify;
    const timer = setInterval(() => setClock(Date.now() + game.offset), 50);
    const impactSound = (e: Event) => {
      const { move, main } = (
        e as CustomEvent<{ move: AttackMove; main: boolean }>
      ).detail;
      if (main) playCombatSound(move, soundRef.current);
    };
    arenaBus.addEventListener("impact", impactSound);
    const moveStarted = (e: Event) => {
      const detail = (
        e as CustomEvent<{ move: AttackMove | "knockdown"; preview: boolean }>
      ).detail;
      if (detail.preview) setPreviewMove(detail.move);
    };
    arenaBus.addEventListener("move-started", moveStarted);
    void game.reconnect().then((ok) => {
      if (ok) {
        setMode("friends");
        setTitleMenu(false);
      }
    });
    return () => {
      clearInterval(timer);
      arenaBus.removeEventListener("impact", impactSound);
      arenaBus.removeEventListener("move-started", moveStarted);
      clearTimeout(toastTimer.current);
      game.onState = () => {};
      game.onEvent = () => {};
      game.onStatus = () => {};
      game.onError = () => {};
      void game.stop();
    };
  }, [game]);
  useEffect(() => {
    writeLocal("fighter", fighter);
    writeLocal("name", name);
    writeLocal("sound", sound);
    if (!game.engine && !game.room && state.phase === "waiting")
      game.preview(fighter, name, botFighter);
  }, [fighter, name, sound, botFighter]);
  useEffect(() => {
    if (state.phase === "fighting" && !modal) input.current?.focus();
  }, [state.phase, modal]);
  useEffect(() => {
    if (!modal) return;
    const previous = document.activeElement as HTMLElement | null;
    const old = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    const focusable = () =>
      Array.from(
        dialog.current?.querySelectorAll<HTMLElement>(
          "button:not(:disabled), input:not(:disabled), a[href]",
        ) ?? [],
      );
    focusable()[0]?.focus();
    const key = (e: KeyboardEvent) => {
      if (e.key === "Escape") setModal(null);
      if (e.key === "Tab") {
        const nodes = focusable(),
          first = nodes[0],
          last = nodes[nodes.length - 1];
        if (e.shiftKey && document.activeElement === first) {
          e.preventDefault();
          last?.focus();
        } else if (!e.shiftKey && document.activeElement === last) {
          e.preventDefault();
          first?.focus();
        }
      }
    };
    document.addEventListener("keydown", key);
    return () => {
      document.body.style.overflow = old;
      document.removeEventListener("keydown", key);
      previous?.focus();
    };
  }, [modal]);
  const self = state.players.find((p) => p.id === game.me) ?? state.players[0],
    opponent = state.players.find((p) => p.id !== self?.id),
    active = ["countdown", "fighting", "roundEnd"].includes(state.phase),
    online = state.mode === "friends" && !!game.room,
    elapsed = Math.max(0, Math.min(clock, state.endsAt) - state.startsAt),
    speed = self?.pace ?? 0,
    rivalSpeed = opponent?.pace ?? 0,
    acc = accuracy(self),
    expected = state.words[wordIndex] ?? "strike",
    remaining =
      state.phase === "waiting"
        ? 60
        : Math.min(60, Math.max(0, Math.ceil((state.endsAt - clock) / 1000)));
  const isPlaying = active || state.phase === "matchEnd";
  const showVersus = state.phase === "countdown" && state.round === 1;
  const countdown = Math.min(
    3,
    Math.max(1, Math.ceil((state.startsAt - clock) / 1000)),
  );
  useEffect(() => {
    if (!isPlaying && !titleMenu) return;
    const previous = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    return () => {
      document.body.style.overflow = previous;
    };
  }, [isPlaying, titleMenu]);
  const leading =
    state.phase === "fighting" &&
    speed > rivalSpeed &&
    (!online || status === "online");
  useEffect(() => {
    if (state.phase === "matchEnd" && self)
      saveMatch(state, self.id, wpm(self, elapsed), accuracy(self));
  }, [state.phase, state.id, state.winner]);
  function typeKey(key: string) {
    if (state.phase !== "fighting" || modal || (online && status !== "online"))
      return;
    if (key === "Enter") {
      useEx();
      return;
    }
    const currentWord = state.words[index.current] ?? "";
    if (!currentWord) return;
    if (key === "Backspace") {
      if (typed.current !== currentWord.slice(0, typed.current.length)) {
        typed.current = typed.current.slice(0, -1);
        setBuffer(typed.current);
        game.input({
          round: round.current,
          seq: ++seq.current,
          kind: "delete",
        });
      }
      return;
    }
    if (key === " ") {
      if (typed.current !== currentWord) typedStreak.current = 0;
      typed.current = "";
      index.current++;
      setBuffer("");
      setWordIndex(index.current);
      game.input({ round: round.current, seq: ++seq.current, kind: "advance" });
      return;
    }
    if (typed.current === currentWord) return;
    if (/^[a-zA-Z]$/.test(key) && typed.current.length < 30) {
      const char = key.toLowerCase();
      const valid =
        typed.current === currentWord.slice(0, typed.current.length) &&
        char === currentWord[typed.current.length];
      playSound(valid ? "key" : "error", sound);
      typed.current += char;
      if (valid) {
        typedStreak.current++;
        if (!game.state.ex) animateLetter(0, typedStreak.current);
      } else typedStreak.current = 0;
      setBuffer(typed.current);
      game.input({
        round: round.current,
        seq: ++seq.current,
        kind: "insert",
        char,
      });
    }
  }
  function handleKey(e: React.KeyboardEvent<HTMLInputElement>) {
    if (e.ctrlKey || e.metaKey || e.altKey || e.nativeEvent.isComposing) return;
    if (
      e.key === "Backspace" ||
      e.key === " " ||
      e.key === "Enter" ||
      /^[a-zA-Z]$/.test(e.key)
    ) {
      e.preventDefault();
      if (e.key === "Enter" && e.repeat) return;
      typeKey(e.key);
    }
  }
  function useEx() {
    if (game.state.ex) return;
    if (state.phase !== "fighting" || modal || (online && status !== "online"))
      return;
    if ((self?.meter ?? 0) < EX_MAX) {
      notify("Charge EX with 40 correct letters, then press Enter.");
      return;
    }
    game.input({ round: round.current, seq: ++seq.current, kind: "special" });
    input.current?.focus();
  }
  function handleInput(e: React.ChangeEvent<HTMLInputElement>) {
    const value = e.target.value.toLowerCase().slice(0, 40),
      previous = typed.current;
    let common = 0;
    while (
      common < previous.length &&
      common < value.length &&
      previous[common] === value[common]
    )
      common++;
    for (let i = previous.length; i > common; i--) typeKey("Backspace");
    for (const char of value.slice(common)) typeKey(char);
    setBuffer(typed.current);
  }
  function enterFullscreen() {
    if (
      !document.fullscreenElement &&
      document.documentElement.requestFullscreen
    ) {
      void document.documentElement.requestFullscreen().catch(() => {});
    }
  }
  async function start() {
    enterFullscreen();
    setBusy(true);
    try {
      round.current = -1;
      await game.practice(fighter, name, botSpeed, botFighter);
      input.current?.focus();
    } finally {
      setBusy(false);
    }
  }
  async function connect(create: boolean) {
    setBusy(true);
    try {
      round.current = -1;
      await game.online(create, code, fighter, name);
      setMode("friends");
    } catch {
    } finally {
      setBusy(false);
    }
  }
  async function leave() {
    if (document.fullscreenElement)
      void document.exitFullscreen().catch(() => {});
    setPreviewMove(null);
    await game.stop();
    round.current = 0;
    seq.current = 0;
    typed.current = "";
    typedStreak.current = 0;
    index.current = 0;
    setBuffer("");
    setWordIndex(0);
    game.me = "you";
    setStatus("local");
    setPracticeStep("player");
    game.preview(fighter, name, botFighter);
    arenaBus.dispatchEvent(new Event("reset"));
  }
  useEffect(() => {
    if (!isPlaying || modal) return;
    const focusTyping = () => {
      if (state.phase === "fighting")
        input.current?.focus({ preventScroll: true });
    };
    const key = (event: KeyboardEvent) => {
      if (
        event.defaultPrevented ||
        event.isComposing ||
        event.ctrlKey ||
        event.metaKey ||
        event.altKey
      )
        return;
      if (event.key === "Escape") {
        event.preventDefault();
        void leave();
        return;
      }
      // Fullscreen changes and clicking the letterbox can move focus away from
      // the hidden input. Keep physical typing working across the whole arena.
      if (
        event.target instanceof HTMLInputElement ||
        event.target instanceof HTMLTextAreaElement ||
        (event.target instanceof HTMLElement && event.target.isContentEditable)
      )
        return;
      if (
        event.key === "Backspace" ||
        event.key === " " ||
        event.key === "Enter" ||
        /^[a-zA-Z]$/.test(event.key)
      ) {
        event.preventDefault();
        if (event.repeat && event.key === "Enter") return;
        typeKey(event.key);
        focusTyping();
      }
    };
    window.addEventListener("focus", focusTyping);
    document.addEventListener("fullscreenchange", focusTyping);
    document.addEventListener("keydown", key);
    return () => {
      window.removeEventListener("focus", focusTyping);
      document.removeEventListener("fullscreenchange", focusTyping);
      document.removeEventListener("keydown", key);
    };
  });
  async function copyInvite() {
    const link = new URL(import.meta.env.VITE_PUBLIC_GAME_URL || location.href);
    link.search = "";
    link.searchParams.set("room", game.room!.roomId);
    try {
      await navigator.clipboard.writeText(link.href);
      notify("Invite link copied. Send it to your opponent.");
    } catch {
      notify(`Room code: ${game.room!.roomId}`);
    }
  }
  const chosen = online ? (self?.fighter ?? fighter) : fighter;
  // Practice always renders the explicit selections; online uses room state.
  const leftFighter = online ? (self?.fighter ?? fighter) : fighter;
  const rightFighter = online ? (opponent?.fighter ?? botFighter) : botFighter;
  const choosingBot = mode === "practice" && practiceStep !== "player";
  const highlightedFighter = choosingBot ? botFighter : chosen;
  function selectRosterFighter(next: Fighter) {
    if (choosingBot) {
      setBotFighter(next);
      setPracticeStep("bot");
    } else setFighter(next);
  }
  const title =
    state.phase === "countdown"
      ? `${countdown}`
      : state.phase === "fighting"
        ? ""
        : state.phase === "waiting"
          ? online
            ? "THE CHALLENGE IS SET"
            : "MAKE EVERY KEY COUNT"
          : state.winner === self?.id
            ? state.phase === "matchEnd"
              ? "VICTORY"
              : "ROUND WON"
            : state.winner
              ? state.phase === "matchEnd"
                ? "DEFEAT"
                : "ROUND LOST"
              : "DRAW";
  const history = useMemo(
    () => readLocal<History[]>("history", []),
    [modal, state.id, state.phase],
  );
  return (
    <>
      <div
        className={`app-shell ${titleMenu ? "title-screen" : isPlaying ? "match-screen" : "selection-screen"}`}
        inert={showVersus}
        aria-hidden={showVersus ? true : undefined}
      >
        {titleMenu && (
          <TitleMenu
            fighter={fighter}
            onPlay={(next) => {
              setMode(next);
              setPracticeStep("player");
              setTitleMenu(false);
            }}
            onControls={() => setModal("rules")}
            onProfile={() => setModal("profile")}
            onHistory={() => setModal("history")}
            sound={sound}
            onSound={() => setSound(!sound)}
            botSpeed={botSpeed}
            onBotSpeed={setBotSpeed}
            blocked={modal !== null}
          />
        )}
        <main>
          <div className="game-layout">
            <section
              className="battle-column"
              aria-label="Battle arena"
              aria-hidden={!isPlaying}
              inert={!isPlaying}
            >
              <div className="arena-toolbar">
                <div
                  className="arena-tabs"
                  role="tablist"
                  aria-label="Game mode"
                >
                  <button
                    role="tab"
                    aria-selected={mode === "practice"}
                    className={mode === "practice" ? "selected" : ""}
                    disabled={active || online}
                    onClick={() => setMode("practice")}
                  >
                    ◈ Practice
                  </button>
                  <button
                    role="tab"
                    aria-selected={mode === "friends"}
                    className={mode === "friends" ? "selected" : ""}
                    disabled={active || online}
                    onClick={() => setMode("friends")}
                  >
                    ⚔ Challenge a friend
                  </button>
                </div>
                <div
                  className={`connection ${status === "offline" ? "bad" : ""}`}
                >
                  <span />
                  {online
                    ? status === "online"
                      ? `${game.ping} MS · ONLINE`
                      : status.toUpperCase()
                    : "LOCAL PRACTICE"}
                </div>
              </div>
              <div
                className="arena-shell"
                onClick={() => input.current?.focus()}
              >
                <div className="arena-hud">
                  <div className="player-hud">
                    <div className="player-name">
                      <img
                        className="hud-fighter-portrait"
                        src={`assets/fighters/${leftFighter}-portrait.webp`}
                        alt={`Player 1: ${fighterName(leftFighter)}`}
                        draggable={false}
                      />
                      <strong>{self?.name ?? name}</strong>
                      <span className="round-dots">
                        {[0, 1].map((i) => (
                          <i
                            key={i}
                            className={i < (self?.wins ?? 0) ? "won" : ""}
                          />
                        ))}
                      </span>
                    </div>
                    <div className="health-track">
                      <div style={{ width: `${self?.hp ?? 100}%` }} />
                    </div>
                    <ExMeter
                      value={self?.meter ?? 0}
                      label="Player 1"
                      onUse={useEx}
                      enabled={
                        state.phase === "fighting" &&
                        (!online || status === "online")
                      }
                    />
                    <div className="hud-bottom">
                      <strong className={speed > rivalSpeed ? "leading" : ""}>
                        {speed} WPM
                      </strong>
                      <span>{self?.hp ?? 100} HP</span>
                    </div>
                  </div>
                  <div className="timer">
                    <strong>{remaining.toString().padStart(2, "0")}</strong>
                    <span>ROUND {state.round || 1}</span>
                  </div>
                  <div className="player-hud opponent">
                    <div className="player-name">
                      <span className="round-dots">
                        {[0, 1].map((i) => (
                          <i
                            key={i}
                            className={i < (opponent?.wins ?? 0) ? "won" : ""}
                          />
                        ))}
                      </span>
                      <strong>{opponent?.name ?? "Waiting for player"}</strong>
                      <img
                        className="hud-fighter-portrait"
                        src={`assets/fighters/${rightFighter}-portrait.webp`}
                        alt={`${online ? "Player 2" : "Computer"}: ${fighterName(rightFighter)}`}
                        draggable={false}
                      />
                    </div>
                    <div className="health-track">
                      <div style={{ width: `${opponent?.hp ?? 100}%` }} />
                    </div>
                    <ExMeter
                      value={opponent?.meter ?? 0}
                      label={online ? "Player 2" : "Computer"}
                    />
                    <div className="hud-bottom">
                      <span>{opponent?.hp ?? 100} HP</span>
                      <strong className={rivalSpeed > speed ? "leading" : ""}>
                        {rivalSpeed} WPM
                      </strong>
                    </div>
                  </div>
                </div>
                <Arena
                  left={leftFighter}
                  right={rightFighter}
                  onReady={setArenaReady}
                  typingPrompt={
                    state.phase === "fighting" ? (
                      <div
                        className={`fighter-typing ${leading ? "is-ready" : ""}`}
                        onClick={() => input.current?.focus()}
                      >
                        <span className="sr-only">
                          Current word: {expected}.
                        </span>
                        <div className="word-track">
                          <div className="word-focus" aria-hidden="true">
                            <div
                              className="current-word"
                              key={`${state.id}:${state.round}:${wordIndex}`}
                            >
                              {expected.split("").map((letter, i) => (
                                <span
                                  key={i}
                                  className={`${i < buffer.length ? (buffer[i] === letter ? "correct" : "incorrect") : ""}`}
                                >
                                  {letter}
                                </span>
                              ))}
                              {buffer.slice(expected.length) && (
                                <span className="incorrect">
                                  {buffer.slice(expected.length)}
                                </span>
                              )}
                            </div>
                          </div>
                          <input
                            ref={input}
                            className="typing-capture"
                            value={buffer}
                            onChange={handleInput}
                            onKeyDown={handleKey}
                            onPaste={(e) => {
                              e.preventDefault();
                              notify(
                                "No shortcuts. Each correct letter powers a move.",
                              );
                            }}
                            aria-label="Type the highlighted word"
                            autoComplete="off"
                            autoCapitalize="off"
                            spellCheck={false}
                            disabled={online && status !== "online"}
                          />
                        </div>
                      </div>
                    ) : null
                  }
                />
                {title && !(state.phase === "waiting" && previewMove) && (
                  <div
                    className={`arena-message ${state.phase === "countdown" ? "counting" : ""} ${["roundEnd", "matchEnd"].includes(state.phase) ? "result" : ""}`}
                  >
                    <div className="message-kicker">
                      {state.phase === "waiting"
                        ? "WELCOME TO THE ARENA"
                        : state.phase === "countdown"
                          ? "GET READY"
                          : state.reason.toUpperCase()}
                    </div>
                    <strong>{title}</strong>
                    <span>
                      {state.phase === "waiting"
                        ? online
                          ? "Both players must be ready to begin."
                          : "Pick your fighter. Your first battle starts below."
                        : state.phase === "countdown"
                          ? "FINGERS ON THE KEYS"
                          : state.phase === "roundEnd"
                            ? "Next round starts shortly."
                            : `${self?.wins ?? 0} — ${opponent?.wins ?? 0} · BEST OF THREE`}
                    </span>
                    {state.phase === "matchEnd" && (
                      <>
                        <button
                          className="primary small"
                          disabled={online && !opponent?.connected}
                          onClick={() => {
                            if (online) {
                              game.rematch();
                              notify("Rematch requested.");
                            } else game.rematch();
                          }}
                        >
                          Rematch
                        </button>
                        <button className="secondary small" onClick={leave}>
                          Character selection
                        </button>
                      </>
                    )}
                  </div>
                )}
                {comboFlash && (
                  <div className="combo-popup">
                    {comboFlash}
                    <span>KEEP THE PRESSURE ON</span>
                  </div>
                )}
                {online && status !== "online" && (
                  <div className="disconnect-banner">
                    {status === "reconnecting"
                      ? "Connection lost. Reconnecting…"
                      : "You’re disconnected. Leave the arena to start again."}
                  </div>
                )}
              </div>
              <div className="stats-strip">
                <div>
                  <span>TYPING SPEED</span>
                  <strong>
                    {speed}
                    <small> WPM</small>
                  </strong>
                </div>
                <div>
                  <span>ACCURACY</span>
                  <strong>
                    {acc}
                    <small>%</small>
                  </strong>
                </div>
                <div>
                  <span>RIVAL PACE</span>
                  <strong>
                    {rivalSpeed}
                    <small> WPM</small>
                  </strong>
                </div>
                <div className="limit-stat">
                  <span>
                    EX METER <small>{self?.meter ?? 0}/40</small>
                  </span>
                  <div className="limit-track">
                    <i
                      style={{ width: `${((self?.meter ?? 0) / 40) * 100}%` }}
                    />
                  </div>
                  <small>40 correct letters · Enter to use EX.</small>
                </div>
              </div>
              {state.phase === "waiting" && !online && mode === "practice" && (
                <section className="move-lab" aria-label="Move lab">
                  <div className="move-lab-heading">
                    <div>
                      <strong>Move lab</strong>
                      <span>Preview animations before you fight.</span>
                    </div>
                    <button
                      disabled={!arenaReady}
                      onClick={() => {
                        setPreviewMove(null);
                        previewAllMoves();
                      }}
                    >
                      Play all actions
                    </button>
                  </div>
                  <div className="move-buttons">
                    {ATTACK_MOVES.map((move) => (
                      <button
                        key={move}
                        disabled={!arenaReady}
                        aria-pressed={previewMove === move}
                        onClick={() => {
                          setPreviewMove(move);
                          animateAttack(0, { move }, false, true);
                        }}
                      >
                        <strong>{getMoveName(chosen, move)}</strong>
                        <span>{MOVES[move].trigger}</span>
                      </button>
                    ))}
                    <button
                      disabled={!arenaReady}
                      aria-pressed={previewMove === "knockdown"}
                      onClick={previewKnockdown}
                    >
                      <strong>Knockdown</strong>
                      <span>Sweeps, launchers & finishers</span>
                    </button>
                  </div>
                </section>
              )}
            </section>
            <aside className="setup-panel" aria-label="Character selection">
              <header className="roster-heading">
                <h1>
                  {choosingBot
                    ? practiceStep === "ready"
                      ? "READY TO FIGHT"
                      : "SELECT BOT FIGHTER"
                    : "SELECT YOUR FIGHTER"}
                </h1>
                <p>
                  {mode === "practice"
                    ? "VS THE COMPUTER"
                    : "CHALLENGE A FRIEND"}
                </p>
              </header>
              <section
                className="roster-preview"
                aria-label={
                  choosingBot ? "Selected bot fighter" : "Selected fighter"
                }
              >
                <img
                  src={`assets/fighters/${highlightedFighter}-portrait.webp`}
                  alt={fighterName(highlightedFighter)}
                  draggable={false}
                />
                <div className="roster-details" aria-live="polite">
                  <span className="eyebrow">
                    {choosingBot ? "COMPUTER" : "PLAYER 1"}
                  </span>
                  <h2>{fighterName(highlightedFighter)}</h2>
                  <p>{TAGS[highlightedFighter]}</p>
                  <dl>
                    <div>
                      <dt>HP</dt>
                      <dd>100</dd>
                    </div>
                    <div>
                      <dt>ROUND</dt>
                      <dd>60 SEC</dd>
                    </div>
                    <div>
                      <dt>MATCH</dt>
                      <dd>BEST OF 3</dd>
                    </div>
                  </dl>
                </div>
                {mode === "practice" && (
                  <button
                    className="primary roster-confirm"
                    disabled={
                      busy ||
                      active ||
                      (practiceStep === "ready" && !arenaReady)
                    }
                    onClick={() => {
                      if (practiceStep === "player") setPracticeStep("bot");
                      else if (practiceStep === "bot") setPracticeStep("ready");
                      else void start();
                    }}
                  >
                    {practiceStep === "player"
                      ? "Select"
                      : practiceStep === "bot"
                        ? "Select bot"
                        : !arenaReady
                          ? "Loading fighters…"
                          : busy
                            ? "Preparing arena…"
                            : "Start battle"}
                    <span>↵</span>
                  </button>
                )}
              </section>
              <div
                className="fighter-grid"
                role="group"
                aria-label="Fighter roster"
                onKeyDown={(event) => {
                  if (
                    !["ArrowLeft", "ArrowRight"].includes(event.key) ||
                    online ||
                    active
                  )
                    return;
                  event.preventDefault();
                  const direction = event.key === "ArrowRight" ? 1 : -1;
                  const next =
                    (FIGHTERS.indexOf(highlightedFighter) +
                      direction +
                      FIGHTERS.length) %
                    FIGHTERS.length;
                  selectRosterFighter(FIGHTERS[next]);
                  event.currentTarget.querySelectorAll("button")[next]?.focus();
                }}
              >
                {FIGHTERS.map((f) => (
                  <button
                    key={f}
                    disabled={active || online}
                    className={`fighter-card ${highlightedFighter === f ? "active" : ""}`}
                    onClick={() => selectRosterFighter(f)}
                    aria-label={`Select ${fighterName(f)}${choosingBot ? " as bot" : ""}`}
                    aria-pressed={highlightedFighter === f}
                  >
                    <img
                      src={`assets/fighters/${f}-portrait.webp`}
                      alt=""
                      decoding="async"
                    />
                    <span>{fighterName(f)}</span>
                    {highlightedFighter === f && (
                      <i>{choosingBot ? "CPU" : "P1"}</i>
                    )}
                  </button>
                ))}
              </div>
              <div className="roster-settings">
                <div
                  className="selection-modes"
                  role="tablist"
                  aria-label="Choose game mode"
                >
                  <button
                    role="tab"
                    aria-selected={mode === "practice"}
                    disabled={online}
                    onClick={() => {
                      setMode("practice");
                      setPracticeStep("player");
                    }}
                  >
                    Practice
                  </button>
                  <button
                    role="tab"
                    aria-selected={mode === "friends"}
                    disabled={online}
                    onClick={() => {
                      setMode("friends");
                      setPracticeStep("player");
                    }}
                  >
                    Challenge a friend
                  </button>
                </div>
                {mode === "practice" ? (
                  <>
                    <div className="practice-matchup">
                      <div>
                        <span>YOU</span>
                        <strong>{fighterName(fighter)}</strong>
                        {practiceStep !== "player" && (
                          <button onClick={() => setPracticeStep("player")}>
                            Change
                          </button>
                        )}
                      </div>
                      <div>
                        <span>CPU</span>
                        <strong>
                          {practiceStep === "player"
                            ? "Choose next"
                            : fighterName(botFighter)}
                        </strong>
                        {practiceStep === "ready" && (
                          <button onClick={() => setPracticeStep("bot")}>
                            Change
                          </button>
                        )}
                      </div>
                    </div>
                    <div className="difficulty-label">
                      <label htmlFor="bot-speed">CPU typing speed</label>
                      <strong>
                        {botSpeed} <small>WPM</small>
                      </strong>
                    </div>
                    <input
                      id="bot-speed"
                      className="range"
                      type="range"
                      min="15"
                      max="100"
                      step="5"
                      value={botSpeed}
                      disabled={active}
                      onChange={(e) => setBotSpeed(Number(e.target.value))}
                    />
                    <div className="range-labels">
                      <span>WARM UP</span>
                      <span>NO MERCY</span>
                    </div>
                  </>
                ) : online ? (
                  <div className="room-panel">
                    <div className="eyebrow">PRIVATE ARENA</div>
                    <button
                      className="room-code"
                      onClick={copyInvite}
                      title="Copy invitation"
                    >
                      {game.room?.roomId}
                      <span>COPY INVITE ⧉</span>
                    </button>
                    <p>
                      {opponent
                        ? "Your rival has arrived."
                        : "Send the invite to a friend."}
                    </p>
                    <div className="ready-list">
                      {state.players.map((p) => (
                        <div key={p.id}>
                          <span>{p.name}</span>
                          <strong>
                            {!p.connected
                              ? "OFFLINE"
                              : p.ready
                                ? "READY"
                                : "WAITING"}
                          </strong>
                        </div>
                      ))}
                    </div>
                    {state.phase === "waiting" && (
                      <button
                        className="primary"
                        disabled={self?.ready || !arenaReady}
                        onClick={() => {
                          enterFullscreen();
                          game.ready();
                        }}
                      >
                        {!arenaReady
                          ? "Loading fighters…"
                          : self?.ready
                            ? "Waiting for opponent…"
                            : "Ready to fight"}
                      </button>
                    )}
                  </div>
                ) : (
                  <>
                    <button
                      className="primary"
                      onClick={() => connect(true)}
                      disabled={busy}
                    >
                      {busy ? "Connecting…" : "Create a room"}
                      <span>＋</span>
                    </button>
                    <div className="or-divider">
                      <span />
                      OR JOIN A CHALLENGE
                      <span />
                    </div>
                    <div className="join-row">
                      <input
                        aria-label="Room code"
                        placeholder="ROOM CODE"
                        value={code}
                        maxLength={12}
                        onChange={(e) => setCode(e.target.value.toUpperCase())}
                        onKeyDown={(e) => {
                          if (e.key === "Enter" && code) void connect(false);
                        }}
                      />
                      <button
                        disabled={busy || !code.trim()}
                        onClick={() => connect(false)}
                      >
                        Join
                      </button>
                    </div>
                  </>
                )}
                {(active || online || state.phase === "matchEnd") && (
                  <button className="leave-button" onClick={leave}>
                    Leave arena
                  </button>
                )}
              </div>
              <footer className="roster-footer">
                <button
                  disabled={busy}
                  onClick={async () => {
                    if (mode === "practice" && practiceStep !== "player") {
                      setPracticeStep(
                        practiceStep === "ready" ? "bot" : "player",
                      );
                      return;
                    }
                    await leave();
                    setTitleMenu(true);
                  }}
                >
                  ← Back
                </button>
                <span>
                  ← / → : SELECT <b>·</b> ENTER : PICK
                </span>
                <span>TYPE FIGHTER</span>
              </footer>
            </aside>
          </div>
        </main>
        {toast && (
          <div className="toast" role="status">
            {toast}
            <button
              aria-label="Dismiss notification"
              onClick={() => setToast("")}
            >
              ×
            </button>
          </div>
        )}
        {modal && (
          <div className="modal-backdrop" onClick={() => setModal(null)}>
            <section
              ref={dialog}
              className="modal"
              role="dialog"
              aria-modal="true"
              aria-label={
                modal === "rules"
                  ? "How to play"
                  : modal === "history"
                    ? "Battle log"
                    : "Player profile"
              }
              onClick={(e) => e.stopPropagation()}
            >
              <button
                className="modal-close"
                aria-label="Close dialog"
                onClick={() => setModal(null)}
              >
                ×
              </button>
              {modal === "rules" ? (
                <>
                  <div className="eyebrow">THE RULES OF ENGAGEMENT</div>
                  <h2>Every letter is a move.</h2>
                  <div className="rule">
                    <b>01</b>
                    <div>
                      <h3>Type and move.</h3>
                      <p>
                        Every correct letter animates your fighter. Press Space
                        to display the next word. You land damage when your
                        current WPM is higher than your rival’s.
                      </p>
                    </div>
                  </div>
                  <div className="rule">
                    <b>02</b>
                    <div>
                      <h3>Build a clean streak.</h3>
                      <p>
                        Every sixth clean letter adds a thrust. Sweeps, overhead
                        strikes, and launchers follow as the streak grows. A
                        mistake breaks the streak; Backspace corrects it.
                      </p>
                    </div>
                  </div>
                  <div className="rule">
                    <b>03</b>
                    <div>
                      <h3>Charge your EX.</h3>
                      <p>
                        Forty correct letters fill your EX meter. Press Enter
                        when full to use your special attack. Space advances to
                        the next word. Win two rounds to take the match. Equal
                        health or double knockouts draw the round.
                      </p>
                    </div>
                  </div>
                  <p className="muted">
                    Practice is local. Friend battles use the arena server. Your
                    profile and battle log stay on this device. Press Escape to
                    return to character selection; in full screen, you may need
                    to press it twice.
                  </p>
                  <button className="primary" onClick={() => setModal(null)}>
                    Got it. Let’s fight.
                  </button>
                </>
              ) : modal === "profile" ? (
                <>
                  <div className="eyebrow">YOUR CORNER OF THE ARENA</div>
                  <h2>Make a name for yourself.</h2>
                  <label className="profile-label" htmlFor="player-name">
                    Fighter name
                  </label>
                  <input
                    id="player-name"
                    className="text-input"
                    maxLength={18}
                    value={name}
                    onChange={(e) => setName(e.target.value)}
                    placeholder="Challenger"
                  />
                  <p className="muted">
                    Saved on this device. Changes apply to your next match.
                  </p>
                  <button
                    className="primary"
                    onClick={() => {
                      if (!name.trim()) setName("Challenger");
                      setModal(null);
                    }}
                  >
                    Save profile
                  </button>
                </>
              ) : (
                <>
                  <div className="eyebrow">EVERY FIGHT TELLS A STORY</div>
                  <h2>
                    Your battle log<span>.</span>
                  </h2>
                  {history.length ? (
                    <div className="history-list">
                      {history.map((m) => (
                        <div className="history-row" key={m.id}>
                          <strong className={m.won ? "win" : "loss"}>
                            {m.won ? "WIN" : "LOSS"}
                          </strong>
                          <div>
                            <b>vs {m.opponent}</b>
                            <span>
                              {new Date(m.date).toLocaleDateString()} ·{" "}
                              {m.mode === "practice"
                                ? "Practice"
                                : "Friend battle"}
                            </span>
                          </div>
                          <span>{m.score}</span>
                          <span>
                            {m.wpm ?? 0} WPM
                            <br />
                            {m.accuracy}% ACC
                          </span>
                        </div>
                      ))}
                    </div>
                  ) : (
                    <div className="empty-log">
                      <span>⚔</span>
                      <h3>A clean slate.</h3>
                      <p>Finish your first match to start your story.</p>
                    </div>
                  )}
                  <p className="muted">
                    Stored locally on this browser. No account or database
                    required.
                  </p>
                </>
              )}
            </section>
          </div>
        )}
      </div>
      {showVersus && (
        <VersusIntro
          left={leftFighter}
          right={rightFighter}
          leftTitle={TAGS[leftFighter]}
          rightTitle={TAGS[rightFighter]}
          countdown={countdown}
        />
      )}
    </>
  );
}
