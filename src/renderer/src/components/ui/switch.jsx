import * as SwitchPrimitive from '@radix-ui/react-switch'
import { cn } from '../../lib/utils.js'

/**
 * 基于 Radix UI 的拨动开关组件，支持受控状态、半选视觉态、关联标签点击与键盘切换。
 * @param {import('@radix-ui/react-switch').SwitchProps & { mixed?: boolean }} props 开关组件属性；mixed 为 true 时呈现半选视觉。
 * @returns {import('react').ReactElement} Radix 拨动开关元素。
 */
export function Switch({ className, mixed = false, ...props }) {
  return (
    <SwitchPrimitive.Root
      data-slot="switch"
      data-mixed={mixed ? 'true' : undefined}
      className={cn(
        'group peer inline-flex h-5 w-9 shrink-0 items-center rounded-full border-0 bg-muted-foreground/35 p-0.5 shadow-xs outline-none transition-colors motion-reduce:transition-none focus-visible:ring-[3px] focus-visible:ring-ring/50 data-[state=checked]:bg-primary data-[mixed=true]:bg-[linear-gradient(90deg,var(--primary)_50%,color-mix(in_srgb,var(--muted-foreground)_35%,transparent)_50%)] disabled:cursor-default disabled:opacity-50',
        className
      )}
      {...props}
    >
      <SwitchPrimitive.Thumb
        data-slot="switch-thumb"
        className={cn(
          'pointer-events-none block size-4 rounded-full bg-background shadow-xs ring-0 transition-transform motion-reduce:transition-none',
          mixed
            ? 'translate-x-2'
            : 'data-[state=checked]:translate-x-4 data-[state=unchecked]:translate-x-0'
        )}
      />
    </SwitchPrimitive.Root>
  )
}
