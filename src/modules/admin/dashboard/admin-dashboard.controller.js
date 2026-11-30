import { StatusCodes } from "http-status-codes";
import asyncHandler from "../../../middlewares/asyncHandler.middleware.js";
import ApiResponse from "../../../shared/responses/api-response.js";
import { getDashboardOverview } from "./admin-dashboard.service.js";

export const getDashboard = asyncHandler(async (req, res) => {
  const data = await getDashboardOverview({
    permissions: req.adminPermissions || [],
  });
  return new ApiResponse(StatusCodes.OK, data, "Dashboard metrics retrieved.").send(res);
});
