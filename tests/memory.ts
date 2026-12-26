import type { Memory } from 'memium/memory';
import { Pointer } from 'memium/pointer';
import { types } from 'memium/primitives';
import { Void } from 'memium/types';
import assert from 'node:assert/strict';
import { suite, test } from 'node:test';

export function testMemory(Memory: new (size: number) => Memory<ArrayBufferLike>) {
	return suite(Memory.name, () => {
		test('initialization', () => {
			const mem = new Memory(1024);

			assert.deepEqual(mem.usage(), { total: 1024, used: 0, free: 1024 });
		});

		test('allocation', () => {
			const mem = new Memory(1024);

			const size = 128;
			const pointer = mem.alloc(size);

			assert.ok(pointer instanceof Pointer);
			assert.equal(pointer.type, Void);

			assert.deepEqual(mem.usage(), { total: 1024, used: size, free: 1024 - size });
		});

		test('freeing memory', () => {
			const mem = new Memory(1024);

			const size = 128;
			const pointer = mem.alloc(size);

			mem.free(pointer);

			assert.deepEqual(mem.usage(), { total: 1024, used: 0, free: 1024 });
		});

		test('reallocation - grow', () => {
			const mem = new Memory(1024);

			const initialSize = 128;
			const pointer = mem.alloc(initialSize);

			const newSize = 256;
			const newPointer = mem.realloc(pointer, newSize);

			assert.deepEqual(mem.usage(), { total: 1024, used: newSize, free: 1024 - newSize });
		});

		test('reallocation - shrink', () => {
			const mem = new Memory(1024);

			const initialSize = 256;
			const pointer = mem.alloc(initialSize);

			const newSize = 128;
			const newPointer = mem.realloc(pointer, newSize);

			assert.equal(pointer.valueOf(), newPointer.valueOf());

			assert.deepEqual(mem.usage(), { total: 1024, used: newSize, free: 1024 - newSize });
		});

		test('at', () => {
			const mem = new Memory(1024);

			const view = mem.at(0);

			assert.ok(view instanceof Uint8Array);
			assert.equal(view.byteLength, mem.size);
			assert.equal(view.byteOffset, 0);
		});

		test('data persistence', () => {
			const mem = new Memory(1024);

			const pointer = mem.alloc(4).as(types.uint32);

			new Uint32Array(mem.buffer, pointer.valueOf(), 1)[0] = 0xbeef;

			assert.equal(pointer.deref(), 0xbeef);
		});

		test('allocation error - too large', () => {
			const mem = new Memory(128);

			assert.throws(() => mem.alloc(256), { code: 'ENOMEM' });
		});

		test('free error - invalid address', () => {
			const mem = new Memory(128);

			assert.throws(() => mem.free(999), { code: 'EINVAL' });
		});

		test('realloc error - invalid address', () => {
			const mem = new Memory(128);

			assert.throws(() => mem.realloc(999, 64), { code: 'EFAULT' });
		});

		test('multiple allocations', () => {
			const mem = new Memory(1024);

			const sizes = [64, 128, 256];
			const pointers = sizes.map(size => mem.alloc(size));

			const usage = mem.usage();
			assert.equal(
				usage.used,
				sizes.reduce((a, b) => a + b, 0)
			);

			// Free middle allocation
			mem.free(pointers[1]);

			const usageAfterFree = mem.usage();
			const used = sizes[0] + sizes[2];
			assert.equal(usageAfterFree.used, used);
			assert.equal(usageAfterFree.free, 1024 - used);
		});

		test('allocating a free section of the same size', () => {
			const mem = new Memory(1024);

			const [first, second] = [mem.alloc(128), mem.alloc(128)];
			mem.free(first);
			assert.equal(mem.alloc(128).valueOf(), first.valueOf());

			mem.free(second);
			assert.deepEqual(mem.usage(), { total: 1024, used: 128, free: 896 });
		});

		test('freeing neighbors', () => {
			const mem = new Memory(1024);

			const pointers = [mem.alloc(256), mem.alloc(256), mem.alloc(512)];
			for (const i of [0, 2, 1]) mem.free(pointers[i]);

			assert.equal(mem.alloc(1024).valueOf(), pointers[0].valueOf());
		});

		test('freeing twice', () => {
			const mem = new Memory(1024);

			const pointer = mem.alloc(128);
			mem.free(pointer);
			assert.throws(() => mem.free(pointer), { code: 'EINVAL' });
		});

		test('freeing part of a section', () => {
			const mem = new Memory(1024);

			const start = mem.alloc(1024).valueOf();
			mem.free(start + 256, 128);
			assert.deepEqual(mem.usage(), { total: 1024, used: 896, free: 128 });
			assert.throws(() => mem.free(start, 512), { code: 'EINVAL' });

			assert.equal(mem.alloc(128).valueOf(), start + 256);
			mem.free(start, 256);
			mem.free(start + 256);
			mem.free(start + 384);
			assert.equal(mem.usage().used, 0);
		});

		test('reallocation - move', () => {
			const mem = new Memory(1024);

			const pointer = mem.alloc(128);
			mem.alloc(128);
			new Uint8Array(mem.buffer, pointer.valueOf(), 128).fill(7);

			const moved = mem.realloc(pointer, 256);
			assert.notEqual(moved.valueOf(), pointer.valueOf());
			assert.ok(new Uint8Array(mem.buffer, moved.valueOf(), 128).every(byte => byte === 7));
			assert.equal(mem.usage().used, 384);
		});

		test('at an offset', () => {
			const mem = new Memory(1024);

			assert.equal(mem.at(1000).byteLength, 24);
		});

		test('at error - out of bounds', () => {
			const mem = new Memory(128);

			assert.throws(() => mem.at(1024), { code: 'EFAULT' });
		});
	});
}
