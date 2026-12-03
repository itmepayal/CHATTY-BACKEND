import { v2 as cloudinary } from "cloudinary";
import fs from "fs/promises";
import {
  cloudinaryName,
  cloudinaryApiKey,
  cloudinaryApiSecret,
} from "../../shared/constants/app.constants.js";

cloudinary.config({
  cloud_name: cloudinaryName,
  api_key: cloudinaryApiKey,
  api_secret: cloudinaryApiSecret,
});

const uploadFileToCloudinary = async (localFilePath, options = {}) => {
  if (!localFilePath) return null;
  const { throwOnError = false, ...uploadOptions } = options || {};
  try {
    const response = await cloudinary.uploader.upload(localFilePath, {
      resource_type: "auto",
      ...uploadOptions,
    });
    return response;
  } catch (error) {
    console.error("Error uploading file to Cloudinary:", error);
    if (throwOnError) throw error;
    return null;
  } finally {
    await fs.unlink(localFilePath).catch(() => {});
  }
};

const deleteFileToCloudinary = async (publicId, resourceType = "image") => {
  try {
    return await cloudinary.uploader.destroy(publicId, {
      resource_type: resourceType,
    });
  } catch (error) {
    console.error("Error deleting file:", error);
    throw error;
  }
};

const uploadBufferToCloudinary = (buffer, options = {}) =>
  new Promise((resolve, reject) => {
    if (!buffer || !Buffer.isBuffer(buffer) || buffer.length === 0) {
      return reject(new Error("Empty image buffer cannot be uploaded."));
    }
    const stream = cloudinary.uploader.upload_stream(
      {
        folder: "chatty/ai-generated",
        resource_type: "image",
        ...options,
      },
      (error, result) => {
        if (error) return reject(error);
        if (!result?.secure_url) {
          return reject(new Error("Cloudinary did not return a secure_url."));
        }
        return resolve(result);
      },
    );
    stream.end(buffer);
  });

export {
  uploadFileToCloudinary,
  uploadBufferToCloudinary,
  deleteFileToCloudinary,
};
