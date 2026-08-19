/**
 * @plugent/forge — the dsh-forge suite reimplemented as Cordis plugins.
 */

export * from './util';
export * from './model-router';
export * from './mail-bridge';
export * from './team-hub';
export * from './injector';
export * from './skill-manager';
export * from './audit-log';

import { ModelRouter } from './model-router';
import { MailBridge } from './mail-bridge';
import { TeamHub } from './team-hub';
import { Injector } from './injector';
import { SkillManager } from './skill-manager';
import { AuditLog } from './audit-log';

/** Mount the whole forge suite in dependency order. */
export function Forge(ctx: any, config: any = {}) {
  ctx.plugin(ModelRouter as any, config.modelRouter || {});
  ctx.plugin(MailBridge as any, config.mailBridge || {});
  ctx.plugin(TeamHub as any, config.teamHub || {});
  ctx.plugin(Injector as any, config.injector || {});
  ctx.plugin(SkillManager as any, config.skillManager || {});
  ctx.plugin(AuditLog as any, config.auditLog || {});
}

Forge.inject = ['platform'];
