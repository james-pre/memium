import { ArrayBufferMemory, WebAssemblyMemory, wasmPageSize } from 'memium/memory';
import { types } from 'memium/primitives';
import assert from 'node:assert/strict';
import { suite, test } from 'node:test';
import { testMemory } from './memory.ts';

testMemory(ArrayBufferMemory);

suite('WebAssemblyMemory', () => {
	const page = 4096;

	test('grows', () => {
		const wasm = new WebAssembly.Memory({ initial: 1, maximum: 4, shared: true });
		const mem = new WebAssemblyMemory(wasm);
		assert.deepEqual(mem.usage(), { total: wasmPageSize, used: wasmPageSize, free: 0 });

		assert.equal(mem.alloc(page).valueOf(), wasmPageSize);
		assert.equal(mem.size, 2 * wasmPageSize);

		// This only needs one more page, since most of it fits in what is left
		assert.equal(mem.alloc(wasmPageSize).valueOf(), wasmPageSize + page);
		assert.equal(mem.size, 3 * wasmPageSize);

		assert.throws(() => mem.alloc(2 * wasmPageSize), { code: 'ENOMEM' });
		assert.equal(mem.size, 3 * wasmPageSize);
	});

	test('has values', () => {
		const mem = new WebAssemblyMemory(new WebAssembly.Memory({ initial: 1, maximum: 4, shared: true }));
		const pointer = mem.alloc(page).as(types.uint32);
		types.uint32.set(mem.buffer, pointer.valueOf(), 0xbeef);
		mem.alloc(wasmPageSize);
		assert.equal(pointer.deref(), 0xbeef);
	});

	test('leaves the memory of the program alone', () => {
		const wasm = new WebAssembly.Memory({ initial: 1, maximum: 8, shared: true });
		const mem = new WebAssemblyMemory(wasm);
		assert.throws(() => mem.free(0), { code: 'EINVAL' });
		assert.throws(() => mem.free(page, page), { code: 'EINVAL' });

		const first = mem.alloc(wasmPageSize).valueOf();
		wasm.grow(1);
		const second = mem.alloc(page).valueOf();
		assert.equal(second, 3 * wasmPageSize);

		mem.free(first);
		mem.free(second);
		assert.equal(mem.alloc(2 * wasmPageSize).valueOf(), second);
	});
});
