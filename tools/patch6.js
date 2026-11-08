/* ai.js: 緊急判定と再評価判定を分離する（ジグザグの主因除去） */
'use strict';
var fs = require('fs');
var p = 'c:/develop/tron_3rd_next2/js/ai.js';
var src = fs.readFileSync(p, 'utf8');

var oldBlock = [
  '    var inCooldown = state.frame < self.nextTurnFrame;',
  '    var sNow = safeSteps(self, dir, self, state);',
  '    // 直進安全度の記録（検証用）: 最後に評価した時点の直進の安全ステップ数を保持',
  '    self.lastEvalFrame = state.frame;',
  '    self.lastEvalStraightSafe = sNow;',
  '    self.lastEvalTurnSafe = -1;',
  '    var emergency = false;',
  '    if (inCooldown) {',
  '      if (sNow > C.AI_TURN_EMERGENCY) {   // クールダウン中は直進維持',
  '        STAT.hold++;',
  '        self.lastDecisionDir = dir;   // 検証用: 直進維持の判断を記録',
  '        self.lastDecisionFrame = state.frame;',
  '        return dir;',
  '      }',
  '      emergency = true;   // 直進がまもなく衝突 → 緊急再評価',
  '    }'
].join('\n');

var newBlock = [
  '    var inCooldown = state.frame < self.nextTurnFrame;',
  '    var sNow = safeSteps(self, dir, self, state);',
  '    // 直進安全度の記録（検証用）: 最後に評価した時点の直進の安全ステップ数を保持',
  '    self.lastEvalFrame = state.frame;',
  '    self.lastEvalStraightSafe = sNow;',
  '    self.lastEvalTurnSafe = -1;',
  '',
  '    // (0) 進路再評価のタイミング制御（5.2-6）:',
  '    //   再評価は「クールダウン中かつ直進安全度が AI_TURN_EMERGENCY 以下」の場合のみ。',
  '    //   安定した直進（安全度高）はクールダウンを維持し、毎フレーム再評価しない。',
  '    //   「緊急」（直進が数ステップ以内に衝突する真の危険）は AI_EMERG_CRITICAL 以下に限定する。',
  '    //   実測では緊急フラグがほぼ常時立っていたため、旋回判断が毎フレーム Berserk に',
  '    //   再検討され、方向の振動（ジグザグ）が発生していた。',
  '    var reval = false;',
  '    if (inCooldown && sNow <= C.AI_TURN_EMERGENCY) {',
  '      reval = true;',
  '    }',
  '    var emergency = reval && sNow <= C.AI_EMERG_CRITICAL;',
  '    self.lastEvalInCd = inCooldown;',
  '    self.lastEvalEmergency = emergency;'
].join('\n');

if (src.indexOf(oldBlock) < 0) { console.error('MISMATCH: old block not found'); process.exit(1); }
src = src.replace(oldBlock, newBlock);

// 旧緊急クールダウン抑制ブロックを新しい判定に置き換える
var oldCool = [
  '    // 緊急時の最小決定間隔（AI_EMERG_COOLDOWN）:',
  '    //   緊急再評価は連続実行による方向の振動を避けるため間隔をあける。',
  '    //   ただし直進が AI_EMERG_CRITICAL ステップ以内に衝突する場合は',
  '    //   安全を優先し、間隔を待たずに再評価する。',
  '    if (emergency && sNow > C.AI_EMERG_CRITICAL &&',
  '        state.frame - self.lastEmergencyFrame < C.AI_EMERG_COOLDOWN) {',
  '      emergency = false;   // 最小間隔内では再評価せず直進維持（クールダウンを厳守）',
  '    }',
  '    if (emergency) self.lastEmergencyFrame = state.frame;   // 緊急評価の実施時刻を記録',
  '    // クールダウン中に緊急再評価が抑制された場合は、以降へ進まず直進を維持する。',
  '    // （ここを通Traditionally評へ進むとクールダウンを無視した旋回が発生し、方向が振動する）',
  '    if (inCooldown && !emergency) {',
  '      STAT.hold++;',
  '      self.lastDecisionDir = dir;',
  '      self.lastDecisionFrame = state.frame;',
  '      return dir;',
  '    }'
].join('\n');

var newCool = [
  '    // 緊急時の最小決定間隔（AI_EMERG_COOLDOWN）:',
  '    //   真の緊急（直進が AI_EMERG_CRITICAL ステップ以内に衝突）のみ対象とし、',
  '    //   間隔 waited ずに即再評価する（安全優先）。',
  '    if (emergency) self.lastEmergencyFrame = state.frame;   // 緊急評価の実施時刻を記録',
  '    // クールダウン中かつ再評価条件を満たさない場合は、直進を維持して終了する。',
  '    //   （ここで評価へ進むとクールダウンを無視した旋回が発生し、方向が振動する）',
  '    if (inCooldown && !reval) {',
  '      STAT.hold++;',
  '      self.lastDecisionDir = dir;',
  '      self.lastDecisionFrame = state.frame;',
  '      return dir;',
  '    }'
].join('\n');

if (src.indexOf(oldCool) < 0) { console.error('MISMATCH: cooldown block not found'); process.exit(1); }
src = src.replace(oldCool, newCool);

// 旧 lastEvalInCd / lastEvalEmergency の設定行（評価ブロック内）を削除
var oldSet = [
  '    self.lastEvalSafes = [safes[0], safes[1], safes[2]];',
  '    self.lastEvalAreas = [0, 0, 0];',
  '    self.lastEvalSelfAhead = [-1, -1, -1];',
  '    self.lastEvalInCd = inCooldown;',
  '    self.lastEvalEmergency = emergency;'
].join('\n');
var newSet = [
  '    self.lastEvalSafes = [safes[0], safes[1], safes[2]];',
  '    self.lastEvalAreas = [0, 0, 0];',
  '    self.lastEvalSelfAhead = [-1, -1, -1];'
].join('\n');
if (src.indexOf(oldSet) < 0) { console.error('MISMATCH: eval setter not found'); process.exit(1); }
src = src.replace(oldSet, newSet);

fs.writeFileSync(p, src, 'utf8');
console.log('OK: patched');
