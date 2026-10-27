// @weft/ui/components: primitives for the logged-in app (t5-app). Import from "@weft/ui/components".
export { Button, buttonVariants, type ButtonProps } from "./button";
export { Card, CardHeading, CardSection, CardFooter } from "./card";
export { Badge, badgeVariants, type BadgeProps } from "./badge";
export { Table, THead, TBody, TR, TH, TD } from "./table";
export { Drawer } from "./drawer";
export { Tabs, TabsList, TabsTrigger, TabsContent } from "./tabs";
export { ShimmerText } from "./shimmer-text";
export { DiffTable, type DiffRow } from "./diff-table";
export { Popover, PopoverTrigger, PopoverContent } from "./popover";
export { Kbd, shortcutLabel } from "./kbd";
export {
  DropdownMenu, DropdownMenuTrigger, DropdownMenuContent, DropdownMenuGroup, DropdownMenuItem, DropdownMenuRadioGroup,
  DropdownMenuRadioItem, DropdownMenuLabel, DropdownMenuSeparator,
} from "./dropdown-menu";

// The chat and Agent page primitives (UI revamp, 2026-10-26): adapted from shadcn/ui's Radix variant (MIT; NOTICE) and
// restyled to Weft's tokens. packages/ui/components.json points the shadcn CLI here; `shadcn add` would overwrite the
// restyle, so diff before accepting anything it writes.
export { Collapsible, CollapsibleTrigger, CollapsibleContent } from "./collapsible";
export {
  Trace, TraceLine, TraceIcon, TraceTitle, TraceDescription, TraceCollapsible, TraceCollapsibleTrigger, TraceCollapsibleContent,
  type TraceStatus,
} from "./trace";
export { MessageGroup, Message, MessageAvatar, MessageContent, MessageHeader, MessageFooter } from "./message";
export { BubbleGroup, Bubble, BubbleContent, bubbleVariants } from "./bubble";
export { Marker, MarkerIcon, MarkerContent, markerVariants } from "./marker";
export { Separator } from "./separator";
export {
  Item, ItemMedia, ItemContent, ItemActions, ItemGroup, ItemSeparator, ItemTitle, ItemDescription, ItemHeader, ItemFooter,
  itemVariants, itemMediaVariants,
} from "./item";
export { Tooltip, TooltipTrigger, TooltipContent, TooltipProvider, TOOLTIP_DELAY_MS, TOOLTIP_SKIP_DELAY_MS } from "./tooltip";
export { HoverCard, HoverCardTrigger, HoverCardContent, HOVER_CARD_OPEN_DELAY_MS, HOVER_CARD_CLOSE_DELAY_MS } from "./hover-card";
export { Input } from "./input";
export { Textarea } from "./textarea";
export {
  InputGroup, InputGroupAddon, InputGroupButton, InputGroupText, InputGroupInput, InputGroupTextarea, focusGroupControl,
  inputGroupAddonVariants, inputGroupButtonVariants,
} from "./input-group";
export { Spinner } from "./spinner";
export { ConfirmDialog } from "./alert-dialog";
export { Empty, EmptyHeader, EmptyTitle, EmptyDescription, EmptyContent, EmptyMedia, emptyMediaVariants } from "./empty";
export {
  MessageScrollerProvider, MessageScroller, MessageScrollerViewport, MessageScrollerContent, MessageScrollerItem,
  MessageScrollerButton, useMessageScroller, useMessageScrollerScrollable, useMessageScrollerVisibility,
} from "./message-scroller";
export { useReducedMotion, useFreshIds } from "./use-motion";
