import { parseParticleFile } from './particleAssetParser';
import { parsePdxParticleAliases } from './particleAliasParser';
import type { ParticleEffect, ParticleDiagnostic } from './particleTypes';
import type { PdxParticleAlias } from './particleAliasParser';

export interface ParticleAssetQueryOptions {
    name?: string;
    limit?: number;
}

export interface ParticleAssetQueryResult {
    file: string;
    kind: 'particle_definition' | 'particle_alias' | 'mixed' | 'unknown';
    totalEffectCount: number;
    totalAliasCount: number;
    returnedEffectCount: number;
    returnedAliasCount: number;
    effectsTruncated: boolean;
    aliasesTruncated: boolean;
    effects: ParticleEffect[];
    aliases: PdxParticleAlias[];
    diagnostics: ParticleDiagnostic[];
    diagnosticCount: number;
    diagnosticsTruncated: boolean;
}

const MAX_LIMIT = 50;
const MAX_DIAGNOSTICS = 200;

/**
 * Parse one Particle text document without I/O. Errors never become an empty
 * successful result: malformed declarations are reported through diagnostics.
 * `.asset` particle definitions and `.gfx` pdxparticle aliases stay distinct.
 */
export function queryParticleAssetText(
    text: string,
    file: string,
    options: ParticleAssetQueryOptions = {},
): ParticleAssetQueryResult {
    const parsed = parseParticleFile(text, file);
    const allAliases = parsePdxParticleAliases(text);
    const limit = Math.max(1, Math.min(MAX_LIMIT, Math.floor(options.limit ?? 25)));
    const wanted = options.name?.trim().toLowerCase();
    const matches = (value: string) => !wanted || value.toLowerCase() === wanted;
    const matchedAliases = allAliases.filter(alias => matches(alias.name));
    const matchedEffects = parsed.effects.filter(effect => matches(effect.name));
    const aliases = matchedAliases.slice(0, limit);
    const effects = matchedEffects.slice(0, limit);
    const diagnostics = parsed.diagnostics.slice(0, MAX_DIAGNOSTICS);
    const kind = parsed.effects.length > 0
        ? (allAliases.length > 0 ? 'mixed' : 'particle_definition')
        : (allAliases.length > 0 ? 'particle_alias' : 'unknown');

    return {
        file,
        kind,
        totalEffectCount: parsed.effects.length,
        totalAliasCount: allAliases.length,
        returnedEffectCount: effects.length,
        returnedAliasCount: aliases.length,
        effectsTruncated: matchedEffects.length > effects.length,
        aliasesTruncated: matchedAliases.length > aliases.length,
        effects,
        aliases,
        diagnostics,
        diagnosticCount: parsed.diagnostics.length,
        diagnosticsTruncated: parsed.diagnostics.length > diagnostics.length,
    };
}
