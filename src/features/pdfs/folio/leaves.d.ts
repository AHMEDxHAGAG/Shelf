export function firstInside(from: number): number;
export function onRight(from: number, n: number): boolean;
export function spreadOf(from: number, n: number): number;
export function pageOf(from: number, pages: number, s: number): number;
export function pagesAt(from: number, pages: number, s: number): { left: number | null; right: number | null };
export function leavesOf(pages: number, from?: number): number;
