import {
  ClipboardType,
  Combine,
  FilePenLine,
  FileText,
  ImagePlus,
  Images,
  LayoutGrid,
  ListOrdered,
  Minimize2,
  PenTool,
  RotateCw,
  Scissors,
  Stamp,
  Trash2,
  Type,
  type LucideIcon,
} from 'lucide-react';

const ICONS: Record<string, LucideIcon> = {
  LayoutGrid,
  Combine,
  FilePenLine,
  Scissors,
  Minimize2,
  RotateCw,
  Trash2,
  Stamp,
  ListOrdered,
  Type,
  FileText,
  PenTool,
  Images,
  ImagePlus,
  ClipboardType,
};

export function ToolIcon({ name, size = 22, strokeWidth = 1.8 }: { name: string; size?: number; strokeWidth?: number }) {
  const Icon = ICONS[name] ?? FileText;
  return <Icon size={size} strokeWidth={strokeWidth} aria-hidden="true" />;
}
