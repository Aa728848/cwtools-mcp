import { expect } from 'chai';
import {
    defaultSharedToolDispatcher,
    parseAnimationStateMachine,
    queryAnimationBinary,
    queryMeshBinary,
    queryModelAssetText,
    type HostServices,
} from 'cwtools-shared';

const EMPTY_MESH = 'QEBiQCEIcGR4YXNzZXRpAgAAAAEAAAAAAAAAW2xvY2F0b3IAW1twYXJ0MQAhAXBmAwAAAAAAAAAAAAAAAAAAgCEBcWYEAAAAAAAAAAAAAAAAAACAAACAvw==';
const SMALL_ANIM = 'QEBiQCEIcGR4YXNzZXRpAgAAAAEAAAAAAAAAW2luZm8AIQNmcHNmAQAAADMzc0EhAnNhaQEAAABMAAAAIQFqaQEAAAABAAAAW1tyb290ACECc2FzAQAAAAEAAAAAIQF0ZgMAAAAAAAAAAAAAAAAAAIAhAXFmBAAAAAAAAAAyMQ0lAAAAgAAAgD8hAXNmAQAAAAAAgD9bc2FtcGxlcwA=';

function toArrayBuffer(base64: string): ArrayBuffer {
    const bytes = Uint8Array.from(Buffer.from(base64, 'base64'));
    return bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength);
}

describe('model asset and animation state-machine query contract', () => {
    it('parses behavioral states, timelines, transitions and starting events from animsm text', () => {
        const parsed = parseAnimationStateMachine(`
global_variables = { speed = 1 }
local_variables = { }
behavioral_states = {
  "idle" = {
    list_layer = { timeline_layer = { timeline = "Clip idle" } }
  }
}
events = { behavioral_state_transition = { name = "go" behavioral_state = "idle" transition_interval = 0.25 } }
timelines = {
  "Clip idle" = { boundary_behavior = loop duration = 2.5 animation = "idle_animation" layer = 1 events = { go } }
}
starting_timeline = { on_enter = { "go" } boundary_behavior = loop }`);
        expect(parsed.diagnostics).to.deep.equal([]);
        expect(parsed.globalVariables).to.deep.equal(['speed']);
        expect(parsed.behavioralStates[0]!.timelines).to.deep.equal(['Clip idle']);
        expect(parsed.timelines[0]).to.include({ name: 'Clip idle', animation: 'idle_animation', duration: 2.5, layer: 1 });
        expect(parsed.events[0]).to.include({ name: 'go', behavioralState: 'idle', transitionInterval: 0.25 });
        expect(parsed.startingTimeline?.onEnter).to.deep.equal(['go']);
    });

    it('queries model text and binary assets with exact names and bounded summaries', () => {
        const entity = queryModelAssetText(`
entity = { name = test_ship pdxmesh = test_mesh state = { animation = idle } }`,
        'model.asset', { name: 'TEST_SHIP' });
        expect(entity.kind).to.equal('entity_asset');
        expect(entity.returnedEntityCount).to.equal(1);
        expect(entity.entities[0]!.pdxmesh).to.equal('test_mesh');
        const gfx = queryModelAssetText('pdxmesh = { name = test_mesh file = "gfx/models/test.mesh" }', 'model.gfx');
        expect(gfx.kind).to.equal('entity_gfx');
        expect(gfx.meshes[0]!.name).to.equal('test_mesh');
        const stateMachine = queryModelAssetText(fsTestAnimSm, 'test.animsm', { name: 'idle' });
        expect(stateMachine.stateMachineSummary?.behavioralStateCount).to.equal(1);
        expect(stateMachine.stateMachineSummary?.animations).to.deep.equal(['idle_animation']);

        const mesh = queryMeshBinary(toArrayBuffer(EMPTY_MESH), 'empty.mesh', { limit: 1 });
        expect(mesh.kind).to.equal('mesh');
        expect(mesh.locators).to.equal(1);
        const anim = queryAnimationBinary(toArrayBuffer(SMALL_ANIM), 'small.anim', { limit: 1 });
        expect(anim.kind).to.equal('animation');
        expect(anim.boneCount).to.be.greaterThan(0);
    });

    it('routes query_model_asset locally for text and binary hosts', async () => {
        let lspCalls = 0;
        const host = {
            workspaceRoot: process.cwd(), readonlyMode: true, writesEnabled: false,
            lsp: { async executeCommand() { lspCalls++; throw new Error('must not call LSP'); } },
            filesystem: {
                async readTextFile(file: string) {
                    return file === 'model.asset'
                        ? { content: 'entity = { name = test_ship pdxmesh = test_mesh }', hasBom: false, exists: true }
                        : { content: '', hasBom: false, exists: false };
                },
                async readBinaryFile(file: string) { return Buffer.from(EMPTY_MESH, 'base64'); },
                async writeTextFile() { throw new Error('read-only'); },
                async list() { return []; },
                async glob() { return []; },
            },
            now: () => Date.now(), log: () => undefined,
        } as unknown as HostServices;
        const text = await defaultSharedToolDispatcher(host, 'query_model_asset', { file: 'model.asset', name: 'test_ship' });
        expect(text.ok).to.equal(true);
        expect((text.data as { returnedEntityCount: number }).returnedEntityCount).to.equal(1);
        const binary = await defaultSharedToolDispatcher(host, 'query_model_asset', { file: 'empty.mesh', limit: 1 });
        expect(binary.ok).to.equal(true);
        expect((binary.data as { kind: string }).kind).to.equal('mesh');
        expect(lspCalls).to.equal(0);
    });
});

const fsTestAnimSm = `
behavioral_states = { "idle" = { list_layer = { timeline_layer = { timeline = "Clip idle" } } } }
timelines = { "Clip idle" = { animation = "idle_animation" } }`;
