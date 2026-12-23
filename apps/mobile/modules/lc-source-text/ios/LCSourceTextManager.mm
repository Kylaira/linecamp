#import <React/RCTUIManager.h>
#import <React/RCTViewManager.h>

@interface LCSourceTextManager : RCTViewManager
@end

@implementation LCSourceTextManager

RCT_EXPORT_MODULE(LCSourceText)

- (UIView *)view {
  return [[UIView alloc] init];
}

@end

@interface LCSourceTextRunManager : RCTViewManager
@end

@implementation LCSourceTextRunManager

RCT_EXPORT_MODULE(LCSourceTextRun)

- (UIView *)view {
  return nil;
}

@end
