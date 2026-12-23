#import "LCSourceTextRun.h"
#import <React/RCTFabricComponentsPlugins.h>
#import "LCSourceTextRunComponentDescriptor.h"
#import <react/renderer/components/LCSourceTextSpec/Props.h>
#import <react/renderer/components/LCSourceTextSpec/RCTComponentViewHelpers.h>

using namespace facebook::react;

@interface LCSourceTextRun () <RCTLCSourceTextRunViewProtocol>

@end

@implementation LCSourceTextRun {
  NSString *_text;
}

+ (ComponentDescriptorProvider)componentDescriptorProvider {
  return concreteComponentDescriptorProvider<
      LCSourceTextRunComponentDescriptor>();
}

- (instancetype)initWithFrame:(CGRect)frame {
  if (self = [super initWithFrame:frame]) {
    static const auto defaultProps =
        std::make_shared<const LCSourceTextRunProps>();
    _props = defaultProps;
  }
  return self;
}

- (void)updateProps:(Props::Shared const &)props
           oldProps:(Props::Shared const &)oldProps {
  const auto &oldViewProps =
      *std::static_pointer_cast<LCSourceTextRunProps const>(_props);
  const auto &newViewProps =
      *std::static_pointer_cast<LCSourceTextRunProps const>(props);

  if (newViewProps.text != oldViewProps.text) {
    NSString *text = [NSString stringWithUTF8String:newViewProps.text.c_str()];
    _text = text;
  }

  [super updateProps:props oldProps:oldProps];
}

+ (BOOL)shouldBeRecycled {
  return NO;
}

Class<RCTComponentViewProtocol> LCSourceTextRunCls(void) {
  return LCSourceTextRun.class;
}

@end
