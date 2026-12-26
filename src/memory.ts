/* eslint-disable @typescript-eslint/no-array-delete, @typescript-eslint/no-for-in-array */
// Work In Progress!

import { UV } from 'kerium';
import { BufferView } from 'utilium/buffer';
import { Pointer } from './pointer.js';
import { Void, type Type } from './types.js';

export interface MemoryUsage {
	total: number;
	used: number;
	free: number;
}

/**
 * A generic memory allocator interface.
 */
export interface Memory<T extends ArrayBufferLike, U extends MemoryUsage = MemoryUsage> extends ArrayBufferView<T> {
	/**
	 * The total size in bytes of this memory.
	 */
	readonly size: number;

	/**
	 * Returns the usage of this memory.
	 */
	usage(): U;

	/**
	 * Allocates `size` bytes of memory.
	 */
	alloc(size: number): Pointer<any>;

	/**
	 * Frees a section of memory, or only `size` bytes from any part of one.
	 */
	free(addr: number | Pointer<any>, size?: number): void;

	/**
	 * Reallocates a section of memory.
	 */
	realloc<T extends Type = Void>(addr: number | Pointer<T>, size: number): Pointer<T>;

	/**
	 * Useful for memory that supports multiple buffers.
	 * This returns the buffer, offset in the buffer, and remaining length at a given address.
	 */
	at(addr: number): ArrayBufferView<T>;
}

/**
 * Keeps track of the last `Memory` instance created.
 * This is used as defaults for various interfaces.
 * @internal
 */
export let _lastMemory: Memory<any> | undefined;

export interface Section {
	size: number;
	isFree: boolean;
}

/**
 * A memory manager that works with a single array buffer.
 * It is not designed for use-cases involving multiple realms or serialization.
 */
export class ArrayBufferMemory<T extends ArrayBufferLike> extends BufferView<T> implements Memory<T> {
	public get size(): number {
		return this.byteLength;
	}

	/**
	 * A map of offsets to sections.
	 * Spare arrays are used for auto-sort and other "magic".
	 */
	protected map: Section[] = [];

	public constructor(
		buffer?: T | ArrayBufferView<T> | ArrayLike<number> | number,
		byteOffset?: number,
		byteLength?: number
	) {
		super(buffer, byteOffset, byteLength);
		this.map.push({ size: this.byteLength, isFree: true });
		_lastMemory = this;
	}

	/** Merges free sections that are next to each other */
	protected collectFreeSections(): void {
		let last: Section | undefined;
		let end = 0;

		for (const key in this.map) {
			const off = Number(key);
			const section = this.map[off];

			if (last && section.isFree && end === off) {
				last.size += section.size;
				delete this.map[off];
			} else last = section.isFree ? section : undefined;

			end = off + section.size;
		}
	}

	/** Finds a free section with at least `size` bytes */
	protected findFree(size: number): number | undefined {
		for (const key in this.map) {
			const off = Number(key);
			if (this.map[off].isFree && this.map[off].size >= size) return off;
		}
	}

	/** Marks the first `size` bytes of a section as used, and the rest of it as free */
	protected take(off: number, size: number): void {
		const rest = this.map[off].size - size;
		this.map[off] = { size, isFree: false };
		if (rest) this.map[off + size] = { size: rest, isFree: true };
	}

	public alloc(size: number): Pointer<Void> {
		const off = this.findFree(size);
		if (off === undefined) throw UV('ENOMEM', 'alloc');

		this.take(off, size);
		return new Pointer(Void, off, this);
	}

	public free(addr: number | Pointer<any>, size?: number): void {
		addr = addr.valueOf();

		const start = Object.keys(this.map)
			.map(Number)
			.findLast(off => off <= addr);
		if (start === undefined || this.map[start].isFree || (size === undefined && start !== addr))
			throw UV('EINVAL', 'free');

		const sectionEnd = start + this.map[start].size;
		const end = size === undefined ? sectionEnd : addr + size;
		if (end <= addr || end > sectionEnd) throw UV('EINVAL', 'free');

		if (start !== addr) this.map[start] = { size: addr - start, isFree: false };
		if (end !== sectionEnd) this.map[end] = { size: sectionEnd - end, isFree: false };
		this.map[addr] = { size: end - addr, isFree: true };

		this.collectFreeSections();
	}

	public realloc<T extends Type = Void>(at: number | Pointer<T>, size: number): Pointer<T> {
		const pointer = at instanceof Pointer ? at : (new Pointer(Void, at, this) as Pointer<any>);
		const addr = pointer.valueOf();
		if (addr > this.byteLength) throw UV('EFAULT');
		if (!(addr in this.map) || this.map[addr].isFree) throw UV('EINVAL', 'realloc');

		const oldSize = this.map[addr].size;
		if (size === oldSize) return pointer;

		if (size < oldSize) {
			this.free(addr + size, oldSize - size);
			return pointer;
		}

		const next = this.map[addr + oldSize] as Section | undefined;

		if (next?.isFree && oldSize + next.size >= size) {
			delete this.map[addr + oldSize];
			this.map[addr].size += next.size;
			this.take(addr, size);
			return pointer;
		}

		const newPointer = new Pointer(pointer.type, this.alloc(size).valueOf(), this);
		new Uint8Array(this.buffer).copyWithin(newPointer.valueOf(), addr, addr + oldSize);
		this.free(addr);
		return newPointer;
	}

	public usage(): MemoryUsage {
		let free = 0;

		for (const key in this.map) {
			const { size, isFree } = this.map[Number(key)];
			if (isFree) free += size;
		}

		return { total: this.byteLength, used: this.byteLength - free, free };
	}

	public at(addr: number): Uint8Array<T> {
		if (addr > this.byteLength) throw UV('EFAULT');
		return new Uint8Array(this.buffer, addr, this.byteLength - addr);
	}
}

/** The size in bytes of a WebAssembly page, which is what its memory grows by */
export const wasmPageSize = 0x10000;

/** The parts of a `WebAssembly.Memory` that are needed to manage it */
export interface GrowableMemory {
	readonly buffer: ArrayBufferLike;
	grow(pages: number): number;
}

/**
 * A memory manager for WebAssembly memory, which is grown when there isn't enough of it.
 * What the memory had to begin with belongs to the program and is never allocated or freed.
 */
export class WebAssemblyMemory extends ArrayBufferMemory<ArrayBufferLike> {
	public constructor(public readonly memory: GrowableMemory) {
		super(memory.buffer);
		this.map = [];
	}

	public override get buffer(): ArrayBufferLike {
		return this.memory.buffer;
	}

	public override get byteLength(): number {
		// The constructor of `ArrayBufferMemory` needs this before there is a `memory`
		return this.memory?.buffer.byteLength ?? 0;
	}

	protected override findFree(size: number): number | undefined {
		return super.findFree(size) ?? this.grow(size);
	}

	/** Adds enough memory for a section of `size` bytes, which can start in free memory at the end */
	protected grow(size: number): number | undefined {
		const last = Object.keys(this.map).map(Number).at(-1);
		const canExtend = last !== undefined && this.map[last].isFree && last + this.map[last].size === this.byteLength;
		const pages = Math.ceil((size - (canExtend ? this.map[last].size : 0)) / wasmPageSize);

		let start: number;
		try {
			start = this.memory.grow(pages) * wasmPageSize;
		} catch {
			return;
		}

		this.map[start] = { size: pages * wasmPageSize, isFree: true };
		this.collectFreeSections();

		// The program can grow its memory at any time, which leaves a gap before what was added here
		return this.findFree(size);
	}
}
