import { expect } from 'chai';
import {
    defaultSharedToolDispatcher,
    parseParticleFile,
    parsePdxParticleAliases,
    queryParticleAssetText,
    resolvePdxParticleEffect,
    type HostServices,
} from 'cwtools-shared';

describe('Particle source parsing and MCP query contract', () => {
    it('accepts a single timestamp/value pair and diagnoses malformed curves', () => {
        const parsed = parseParticleFile(`
particle = {
    name = curve_test
    animation = { name = valid curve = { 0 0 } op = MUL time = life }
    animation = { name = odd curve = { 0 0 0.5 } op = MUL time = life }
    animation = { name = unordered curve = { 0 0 0 1 } op = ADD time = life }
}`, 'curves.asset');
        expect(parsed.diagnostics.map(item => item.message)).to.deep.equal([
            'Animation curve must contain complete timestamp/value pairs.',
            'Animation curve timestamps must be strictly increasing.',
        ]);
        expect(parsed.effects[0]!.animations[0]!.points).to.deep.equal([{ x: 0, y: 0 }]);
    });

    it('parses pdxparticle aliases and resolves multiplicative chains without inventing cycles', () => {
        const aliases = parsePdxParticleAliases(`
objectTypes = {
    pdxparticle = { name = "outer" type = "inner" scale = 2 }
    pdxparticle = { name = "inner" type = "effect" scale = 3 }
    pdxparticle = { name = "cycle_a" type = "cycle_b" scale = 2 }
    pdxparticle = { name = "cycle_b" type = "cycle_a" scale = 2 }
}`, 'aliases.gfx');
        const map = new Map(aliases.map(alias => [alias.name, alias]));
        const effect = { name: 'effect', scale: 0.5, subsystems: [], animations: [], forces: [] };
        const resolved = resolvePdxParticleEffect('outer', map, new Map([['effect', effect]]));
        expect(resolved?.name).to.equal('outer');
        expect(resolved?.scale).to.equal(3);
        expect(resolvePdxParticleEffect('cycle_a', map, new Map())).to.equal(undefined);
    });

    it('queries definitions and aliases with exact name filtering and bounded results', () => {
        const asset = `
particle = { name = Alpha subsystem = { name = first emitter_type = point } }
particle = { name = Beta subsystem = { name = second emitter_type = sphere } }
`;
        const onlyAlpha = queryParticleAssetText(asset, 'particles.asset', { name: 'alpha', limit: 1 });
        expect(onlyAlpha.kind).to.equal('particle_definition');
        expect(onlyAlpha.totalEffectCount).to.equal(2);
        expect(onlyAlpha.returnedEffectCount).to.equal(1);
        expect(onlyAlpha.effects[0]!.subsystems[0]!.emitterType).to.equal('point');
        expect(onlyAlpha.effectsTruncated).to.equal(false);

        const aliases = queryParticleAssetText('objectTypes = { pdxparticle = { name = Alias type = Alpha scale = 0.5 } }', 'aliases.gfx');
        expect(aliases.kind).to.equal('particle_alias');
        expect(aliases.aliases).to.deep.equal([{ name: 'Alias', type: 'Alpha', scale: 0.5 }]);
    });

    it('routes query_particle_asset locally without an LSP and reports missing files', async () => {
        let lspCalls = 0;
        const host = {
            workspaceRoot: process.cwd(),
            readonlyMode: true,
            writesEnabled: false,
            lsp: { async executeCommand() { lspCalls++; throw new Error('must not call LSP'); } },
            filesystem: {
                async readTextFile(file: string) {
                    return file === 'gfx/particles/demo.asset'
                        ? { content: 'particle = { name = demo subsystem = { name = glow } }', hasBom: false, exists: true }
                        : { content: '', hasBom: false, exists: false };
                },
                async writeTextFile() { throw new Error('read-only'); },
                async list() { return []; },
                async glob() { return []; },
            },
            now: () => Date.now(),
            log: () => undefined,
        } as unknown as HostServices;
        const found = await defaultSharedToolDispatcher(host, 'query_particle_asset', { file: 'gfx/particles/demo.asset', name: 'demo' });
        expect(found.ok).to.equal(true);
        expect((found.data as { effects: Array<{ name: string }> }).effects[0]!.name).to.equal('demo');
        expect(lspCalls).to.equal(0);
        const missing = await defaultSharedToolDispatcher(host, 'query_particle_asset', { file: 'gfx/particles/missing.asset' });
        expect(missing.ok).to.equal(false);
        expect(missing.error?.code).to.equal('file_not_found');
    });
});
