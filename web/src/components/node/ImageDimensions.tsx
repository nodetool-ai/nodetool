import { Box } from "../ui_primitives";
import { memo } from "react";
import "./ImageDimensions.css";

interface ImageDimensionsProps {
  width: number;
  height: number;
}

const ImageDimensions: React.FC<ImageDimensionsProps> = ({ width, height }) => {
  return (
    <Box className="image-dimensions nt-web-image-dimensions-bfd4ae-styles">
      {width}×{height}
    </Box>
  );
};

export default memo(ImageDimensions);
