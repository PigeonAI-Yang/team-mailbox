export declare const LIMITS_PATH: string;
export declare const GUARDRAIL_FILES: Set<string>;
export declare const DECLARATION: RegExp;

export declare function hasGuardrailDeclaration(text: string | null | undefined): boolean;

export declare function compareLimitMaps(input: {
  baseLimits: Record<string, number>;
  headLimits: Record<string, number>;
  fileExistsAtHead: (rel: string) => boolean;
  declared: boolean;
}): { details: string[]; notes: string[] };

export declare function isGuardrailFile(rel: string): boolean;
export declare function isFixTitle(title: string | null | undefined): boolean;
export declare function regressionEvidence(diff: string): {
  testDeclarations: number;
  assertions: number;
  pass: boolean;
};
export declare function isSourceFile(rel: string): boolean;
export declare function extractImportSpecifiers(source: string): string[];
export declare function resolveImportCandidates(testFile: string, spec: string): string[];
export declare function relatedRegressionEvidence(input: {
  diff: string;
  changedSources: string[];
  readFile: (rel: string) => string | null;
}): { testFiles: string[]; relatedFiles: string[]; pass: boolean };
