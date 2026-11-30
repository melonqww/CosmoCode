export function validateArguments(schema: unknown,value: unknown): string|null;
export function validateToolInput(name: string,args: Record<string,unknown>,schema: unknown): string|null;
export function outcome(name: string,result: unknown): {status: 'verified'|'unverified'|'failed';reason:string};
