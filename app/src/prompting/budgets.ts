/**
 * Token budget constants for prompt composition blocks.
 * All values are in approximate tokens.
 *
 * These budgets help ensure prompts stay within model context limits
 * while maintaining good content distribution across different sources.
 */

export interface BlockBudgets {
  /** User-typed notes per section (highest priority) */
  authorNotes: number;
  /** Extracted measures data in structured format */
  measures: number;
  /** User-attached rubric/guidance content */
  rubric: number;
  /** Style card description + phrasebook examples */
  styleAndPhrasebook: number;
  /** Hard total limit across all blocks combined */
  hardTotal: number;
}

export const BLOCK_BUDGETS: BlockBudgets = {
  authorNotes: 25000,    // Full psych reports, de-identify docs
  measures: 10000,       // Large assessment batteries (BASC, WISC, MMPI combined)
  rubric: 2000,          // Rubric guidance
  styleAndPhrasebook: 1000,
  hardTotal: 40000       // 32k context models with headroom
};

/**
 * Pre-calculated totals for common budget combinations.
 * Useful for quick checks without summing individual budgets.
 */
export const BUDGET_TOTALS = {
  /** All content blocks except style/phrasebook */
  contentOnly: BLOCK_BUDGETS.authorNotes +
               BLOCK_BUDGETS.measures +
               BLOCK_BUDGETS.rubric,

  /** Content + style blocks */
  withStyle: BLOCK_BUDGETS.authorNotes +
             BLOCK_BUDGETS.measures +
             BLOCK_BUDGETS.rubric + BLOCK_BUDGETS.styleAndPhrasebook,

  /** Everything except author notes (for overflow calculations) */
  supportingContent: BLOCK_BUDGETS.measures +
                     BLOCK_BUDGETS.rubric +
                     BLOCK_BUDGETS.styleAndPhrasebook
};

/**
 * Budget allocation priorities for content trimming.
 * Higher numbers = higher priority (less likely to be trimmed).
 */
export const BUDGET_PRIORITIES = {
  authorNotes: 10,        // Highest - user input
  measures: 6,            // Medium - structured data
  rubric: 7,              // Medium-high - user guidance
  styleAndPhrasebook: 3   // Low - style guidance
} as const;

/**
 * Gets the budget for a specific block type.
 * Useful for dynamic budget lookups.
 *
 * @param blockType The block type to get budget for
 * @returns Token budget for the block, or 0 if not found
 */
export function getBlockBudget(blockType: keyof BlockBudgets): number {
  return BLOCK_BUDGETS[blockType] || 0;
}

/**
 * Gets the priority for a specific block type.
 * Useful for determining trim order when over budget.
 *
 * @param blockType The block type to get priority for
 * @returns Priority number (higher = less likely to trim)
 */
export function getBlockPriority(blockType: keyof typeof BUDGET_PRIORITIES): number {
  return BUDGET_PRIORITIES[blockType] || 0;
}

// Adaptive budgeting weights (relative importance)
export const WEIGHTS = {
  authorNotes: 3,
  measures: 2,
  rubric: 1.5,
  // styleAndPhrasebook combines styleCard/custom + phrasebook guidance
  styleAndPhrasebook: 1.5,
  // Note: sectionInstruction and styleExamples are accounted for via overhead
} as const;

/**
 * Create proportional budgets from an effective context window, after reserving overhead.
 * Returns per-block caps and the computed hardTotal.
 */
export function makeBudgets(effectiveWindow: number, overhead: number): BlockBudgets {
  const minPerBlock = 64; // ensure every block gets some room
  const reserved = Math.max(0, Math.floor(overhead));
  const total = Math.max(0, Math.floor(effectiveWindow) - reserved);

  const keys = ['authorNotes','measures','rubric','styleAndPhrasebook'] as const;
  const totalWeight = keys.reduce((sum, k) => sum + (WEIGHTS as any)[k], 0);
  if (totalWeight <= 0 || total <= 0) {
    // Fallback to static budgets if inputs invalid
    return { ...BLOCK_BUDGETS };
  }

  const alloc: any = {};
  for (const k of keys) {
    const share = (WEIGHTS as any)[k] / totalWeight;
    alloc[k] = Math.max(minPerBlock, Math.floor(total * share));
  }

  // hardTotal is the available token pool for blocks
  alloc.hardTotal = Math.max(alloc.authorNotes + alloc.measures + alloc.rubric + alloc.styleAndPhrasebook, total);
  return alloc as BlockBudgets;
}

/**
 * Model-specific context window configurations for RAG.
 */
export interface ModelContextConfig {
  contextWindow: number;
  measuresbudget: number;
  ragBudget: number;
  otherBudget: number;
}

/**
 * Get adaptive budgets based on model name.
 * 
 * @param modelName Name of the LLM model
 * @returns Model-specific budget configuration
 */
export function getAdaptiveBudgets(modelName: string): ModelContextConfig {
  const modelLower = modelName.toLowerCase();
  
  // Qwen 3-1.7B (32k context, CPU-only)
  if (modelLower.includes('qwen') && (modelLower.includes('1.7') || modelLower.includes('0.6'))) {
    return {
      contextWindow: 32000,
      measuresbudget: 3000,    // 30-50 measures
      ragBudget: 8000,         // 8-10 chunks
      otherBudget: 1000        // Style, phrasebook, etc.
    };
  }
  
  // Phi-4 (128k context, GPU)
  if (modelLower.includes('phi-4') || modelLower.includes('phi4')) {
    return {
      contextWindow: 128000,
      measuresbudget: 20000,   // 300+ measures
      ragBudget: 90000,        // 100+ chunks, entire documents!
      otherBudget: 10000
    };
  }
  
  // Llama 3.2 (128k context)
  if (modelLower.includes('llama') && modelLower.includes('3.2')) {
    return {
      contextWindow: 128000,
      measuresbudget: 20000,
      ragBudget: 90000,
      otherBudget: 10000
    };
  }
  
  // Default (conservative for unknown models)
  return {
    contextWindow: 16000,
    measuresbudget: 2000,
    ragBudget: 10000,
    otherBudget: 1000
  };
}

/**
 * Calculate available tokens for RAG context.
 * 
 * @param modelName Name of the LLM model
 * @param measuresCount Number of measures to include
 * @returns Available tokens for RAG retrieval
 */
export function getAvailableRagTokens(modelName: string, measuresCount: number = 0): number {
  const config = getAdaptiveBudgets(modelName);
  
  // Reserve for system prompt, instruction, and output
  const systemReserved = 3000;
  
  // Estimate measures tokens (roughly 50 tokens per measure)
  const measuresTokens = Math.min(measuresCount * 50, config.measuresbudget);
  
  // Calculate available for RAG
  const available = config.contextWindow - systemReserved - measuresTokens - config.otherBudget;
  
  return Math.max(1000, Math.min(available, config.ragBudget));
}
