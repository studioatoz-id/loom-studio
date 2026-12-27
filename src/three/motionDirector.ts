import type { PoseId } from './motionLibrary';

export interface DirectedStage {
  pose: PoseId;
  duration: number;
  speedScale: number;
  amplitudeScale: number;
  leanOffset: number;
  turnRate: number;
  label: string;
}

export interface DirectedMotionPlan {
  prompt: string;
  summary: string;
  stages: DirectedStage[];
  totalDuration: number;
  suggestedWind?: number;
}

export const DIRECTOR_PROMPT_EXAMPLES: ReadonlyArray<string> = [
  'Walk smoothly into a jog and back',
  'Confident runway catwalk with spin',
  'Explosive sprint leaning forward in wind',
  'Athletic jump with soft landing then hero pose',
  'Fighter guard into spinning roundhouse kick',
];

const POSE_LABELS: Record<PoseId, string> = {
  'a-pose': 'Static',
  hero: 'Hero Pose',
  idle: 'Idle Breath',
  walk: 'Gait Walk',
  'walk-to-jog': 'Walk ↔ Jog',
  run: 'Jog / Run',
  sprint: 'Sprint',
  catwalk: 'Catwalk',
  'jump-land': 'Jump & Land',
  kick: 'Soccer Kick',
  roundhouse: 'Roundhouse Kick',
  'hero-guard': 'Fighter Guard',
  dance: 'Groove Dance',
  victory: 'Victory',
};

function detectSpeedScale(text: string): number {
  if (/(very slow|slowly|slow|calm|gentle|relaxed|easy)/.test(text)) return 0.68;
  if (/(explosive|fast|quick|rapid|sprint|power|aggressive)/.test(text)) return 1.32;
  if (/(intense|dramatic|hard|dynamic|athletic)/.test(text)) return 1.16;
  return 1.0;
}

function detectAmplitude(text: string): number {
  if (/(subtle|soft|light|gentle|calm|minimal)/.test(text)) return 0.80;
  if (/(dramatic|power|high|big|wide|bold|explosive|intense)/.test(text)) return 1.16;
  return 1.0;
}

function detectLeanOffset(text: string): number {
  if (/(lean(ing)? forward|crouch|low|charge|attack)/.test(text)) return 0.08;
  if (/(upright|tall|proud|straight|poised)/.test(text)) return -0.04;
  return 0;
}

function detectTurnRate(text: string): number {
  if (/(spinning|spin|turn around|360|pivot|twirl)/.test(text)) return 1.1;
  return 0;
}

function detectWind(text: string): number | undefined {
  if (/(storm|gale|strong wind|heavy wind)/.test(text)) return 8.5;
  if (/(wind|breeze|gust|outdoor|flowing)/.test(text)) return 5.5;
  return undefined;
}

function matchPoseFromClause(clause: string): { pose: PoseId; defaultDur: number } | null {
  if (/walk.{0,18}(to|into|and).{0,12}(jog|run)|(jog|run).{0,14}back/.test(clause)) {
    return { pose: 'walk-to-jog', defaultDur: 13.2 };
  }
  if (/(catwalk|runway|fashion|model walk|strut)/.test(clause)) {
    return { pose: 'catwalk', defaultDur: 4.8 };
  }
  if (/(dance|groove|party|samba|boogie)/.test(clause)) {
    return { pose: 'dance', defaultDur: 3.0 };
  }
  if (/(roundhouse|spinning kick|high kick|karate|martial|taekwondo)/.test(clause)) {
    return { pose: 'roundhouse', defaultDur: 2.6 };
  }
  if (/(soccer kick|shoot|strike|kick)/.test(clause)) {
    return { pose: 'kick', defaultDur: 2.4 };
  }
  if (/(jump|leap|hop|land|landing|vault|parkour)/.test(clause)) {
    return { pose: 'jump-land', defaultDur: 2.4 };
  }
  if (/(guard|fight|boxing|combat|ready stance|martial stance|defend|punch)/.test(clause)) {
    return { pose: 'hero-guard', defaultDur: 2.8 };
  }
  if (/(sprint|dash|full speed|bolt|charge)/.test(clause)) {
    return { pose: 'sprint', defaultDur: 2.8 };
  }
  if (/(jog|run|running|trot|chase)/.test(clause)) {
    return { pose: 'run', defaultDur: 3.2 };
  }
  if (/(walk|stroll|march|pace|step)/.test(clause)) {
    return { pose: 'walk', defaultDur: 3.6 };
  }
  if (/(victory|celebrat|cheer|arms up|win|triumph)/.test(clause)) {
    return { pose: 'victory', defaultDur: 3.0 };
  }
  if (/(hero|superhero|pose|stand tall|confident pose|flex|power stance)/.test(clause)) {
    return { pose: 'hero', defaultDur: 2.8 };
  }
  if (/(idle|breath|breathe|relax|rest|wait|calm)/.test(clause)) {
    return { pose: 'idle', defaultDur: 3.0 };
  }
  if (/(static|freeze|stop|a-pose|neutral|default)/.test(clause)) {
    return { pose: 'a-pose', defaultDur: 2.0 };
  }
  return null;
}

/**
 * Scenario-inspired natural-language Motion Director.
 * Parses single- or multi-stage movement descriptions into choreographed,
 * cross-faded `DirectedMotionPlan` timelines with speed, lean, turn & wind cues.
 */
export function parseMotionPrompt(rawPrompt: string): DirectedMotionPlan {
  const prompt = rawPrompt.trim();
  const lower = prompt.toLowerCase();
  const globalSpeed = detectSpeedScale(lower);
  const globalAmp = detectAmplitude(lower);
  const globalLean = detectLeanOffset(lower);
  const globalTurn = detectTurnRate(lower);
  const suggestedWind = detectWind(lower);

  const stages: DirectedStage[] = [];

  // Detect full compound walk <-> jog transition first so splitting on "into" won't break it
  if (/walk.{0,20}(to|into|and).{0,14}(jog|run)/.test(lower) && !/(kick|jump|catwalk|roundhouse|victory|hero)/.test(lower)) {
    stages.push({
      pose: 'walk-to-jog',
      duration: 13.2,
      speedScale: globalSpeed,
      amplitudeScale: globalAmp,
      leanOffset: globalLean,
      turnRate: globalTurn,
      label: POSE_LABELS['walk-to-jog'],
    });
  } else {
    const clauses = lower
      .split(/\b(?:then|and then|into|->|followed by)\b|[,;]+/i)
      .map((s) => s.trim())
      .filter(Boolean);

    for (const clause of clauses) {
      const hit = matchPoseFromClause(clause);
      if (!hit) continue;
      // Avoid duplicating identical consecutive pose stages
      if (stages.length > 0 && stages[stages.length - 1].pose === hit.pose) continue;
      const clauseSpeed = detectSpeedScale(clause);
      const clauseAmp = detectAmplitude(clause);
      const clauseLean = detectLeanOffset(clause);
      const clauseTurn = detectTurnRate(clause);
      stages.push({
        pose: hit.pose,
        duration: hit.defaultDur,
        speedScale: clauseSpeed !== 1.0 ? clauseSpeed : globalSpeed,
        amplitudeScale: clauseAmp !== 1.0 ? clauseAmp : globalAmp,
        leanOffset: clauseLean !== 0 ? clauseLean : globalLean,
        turnRate: clauseTurn !== 0 ? clauseTurn : globalTurn,
        label: POSE_LABELS[hit.pose],
      });
    }
  }

  // Fallback when prompt is vague or unrecognized
  if (stages.length === 0) {
    const directHit = matchPoseFromClause(lower);
    const pose: PoseId = directHit ? directHit.pose : /spin|turn|model|style/.test(lower) ? 'catwalk' : 'walk-to-jog';
    stages.push({
      pose,
      duration: directHit ? directHit.defaultDur : pose === 'catwalk' ? 4.8 : 13.2,
      speedScale: globalSpeed,
      amplitudeScale: globalAmp,
      leanOffset: globalLean,
      turnRate: globalTurn,
      label: POSE_LABELS[pose],
    });
  }

  const totalDuration = stages.reduce((acc, s) => acc + s.duration, 0);
  const summaryParts = [stages.map((s) => s.label).join(' → ')];
  if (Math.abs(globalSpeed - 1) > 0.05) summaryParts.push(`${globalSpeed.toFixed(2)}×`);
  if (globalTurn > 0) summaryParts.push('spin');
  if (suggestedWind) summaryParts.push(`wind ${suggestedWind.toFixed(1)}`);

  return {
    prompt: prompt || stages.map((s) => s.label).join(' → '),
    summary: summaryParts.join(' · '),
    stages,
    totalDuration,
    suggestedWind,
  };
}
