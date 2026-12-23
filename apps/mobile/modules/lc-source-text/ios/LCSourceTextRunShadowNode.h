#pragma once

#include <react/renderer/components/LCSourceTextSpec/EventEmitters.h>
#include <react/renderer/components/LCSourceTextSpec/Props.h>
#include <react/renderer/components/LCSourceTextSpec/States.h>
#include <react/renderer/components/view/ConcreteViewShadowNode.h>

namespace facebook::react {
extern const char LCSourceTextRunComponentName[];

using LCSourceTextRunShadowNode =
    ConcreteViewShadowNode<LCSourceTextRunComponentName, LCSourceTextRunProps,
                           LCSourceTextRunEventEmitter, LCSourceTextRunState>;
} // namespace facebook::react
