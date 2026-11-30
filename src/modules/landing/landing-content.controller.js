import { z } from "zod";
import ApiResponse from "../../shared/responses/api-response.js";
import { getPublishedLandingContent, getAdminLandingContent, saveLandingDraft, publishLandingContent } from "./landing-content.service.js";

export const landingDraftSchema = z.object({}).passthrough();
export const getPublicLanding = async (_req, res, next) => { try { res.set("Cache-Control", "public, max-age=30, stale-while-revalidate=120"); return new ApiResponse(200, await getPublishedLandingContent(), "Published landing content").send(res); } catch (e) { next(e); } };
export const getAdminLanding = async (_req, res, next) => { try { return new ApiResponse(200, await getAdminLandingContent(), "Landing content").send(res); } catch (e) { next(e); } };
export const putDraft = async (req, res, next) => { try { return new ApiResponse(200, await saveLandingDraft(req.body, req), "Draft saved").send(res); } catch (e) { next(e); } };
export const publish = async (req, res, next) => { try { return new ApiResponse(200, await publishLandingContent(req, true), "Landing page published").send(res); } catch (e) { next(e); } };
export const unpublish = async (req, res, next) => { try { return new ApiResponse(200, await publishLandingContent(req, false), "Landing page unpublished").send(res); } catch (e) { next(e); } };
