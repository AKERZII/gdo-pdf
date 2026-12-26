import { Navigate, useParams } from 'react-router-dom';
import { findTool } from '../tools/registry';
import {
  CompressTool,
  MergeTool,
  RemovePagesTool,
  RotateTool,
  SplitTool,
} from '../tools/OrganizeTools';
import { MetadataTool, PageNumbersTool, WatermarkTool } from '../tools/EditTools';
import { AddTextTool } from '../tools/AddTextTool';
import { EditTextTool } from '../tools/EditTextTool';
import { SignTool } from '../tools/SignTool';
import { ImagesToPdfTool, PdfToImagesTool, PdfToTextTool } from '../tools/ConvertTools';

const TOOL_COMPONENTS = {
  merge: MergeTool,
  split: SplitTool,
  compress: CompressTool,
  rotate: RotateTool,
  'remove-pages': RemovePagesTool,
  'edit-text': EditTextTool,
  watermark: WatermarkTool,
  'page-numbers': PageNumbersTool,
  'add-text': AddTextTool,
  metadata: MetadataTool,
  sign: SignTool,
  'pdf-to-images': PdfToImagesTool,
  'images-to-pdf': ImagesToPdfTool,
  'pdf-to-text': PdfToTextTool,
} as const;

export function ToolPage() {
  const { toolId } = useParams<{ toolId: string }>();
  const tool = findTool(toolId);
  if (!tool || tool.id === 'editor') return <Navigate to="/" replace />;
  const Component = TOOL_COMPONENTS[tool.id as keyof typeof TOOL_COMPONENTS];
  if (!Component) return <Navigate to="/" replace />;
  return <Component />;
}
