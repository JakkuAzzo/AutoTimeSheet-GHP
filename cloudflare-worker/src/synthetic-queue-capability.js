// An internal object identity, never derived from a request or environment
// variable. The production HTTP entry point does not supply this capability.
export const syntheticQueueCapability = Symbol('isolated synthetic queue capability');
// Only the isolated gateway supplies the resolver and listing verifier.
// Symbol keys cannot be provided by JSON requests or Worker settings.
export const syntheticWorkbookResolver = Symbol('isolated workbook resolver');
export const syntheticWorkbookListing = Symbol('isolated workbook listing');
